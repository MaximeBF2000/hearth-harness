//! Free web search (DuckDuckGo HTML endpoints, or a self-hosted SearXNG) and page fetching.

use super::{ToolContext, ToolOutput, arg_str, arg_u64};
use anyhow::{Result, bail};
use scraper::{Html, Selector};
use serde::Serialize;
use serde_json::{Value, json};
use std::time::Duration;

const USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const DEFAULT_MAX_RESULTS: usize = 8;
const MAX_RESULTS: usize = 20;
const MAX_FETCH_BYTES: usize = 5 * 1024 * 1024;
const TEXT_WRAP_WIDTH: usize = 120;

#[derive(Debug, Clone, Serialize)]
pub struct SearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(REQUEST_TIMEOUT)
        .build()
        .unwrap_or_default()
}

pub async fn search(args: &Value, ctx: &ToolContext) -> ToolOutput {
    let query = try_arg!(arg_str(args, "query")).trim().to_string();
    let max = arg_u64(args, "max_results").map(|n| n as usize).unwrap_or(DEFAULT_MAX_RESULTS).clamp(1, MAX_RESULTS);

    let results = if ctx.search_provider == "searxng" && !ctx.searxng_url.trim().is_empty() {
        searxng(&ctx.searxng_url, &query).await
    } else {
        duckduckgo(&query).await
    };
    let mut results = match results {
        Ok(r) => r,
        Err(e) => return ToolOutput::error(format!("Web search failed: {e}")),
    };
    results.truncate(max);

    let text = if results.is_empty() {
        "No results.".to_string()
    } else {
        results
            .iter()
            .enumerate()
            .map(|(i, r)| format!("{}. {}\n   {}\n   {}", i + 1, r.title, r.url, r.snippet))
            .collect::<Vec<_>>()
            .join("\n\n")
    };
    ToolOutput::ok(text, json!({ "query": query, "results": results }))
}

pub async fn duckduckgo(query: &str) -> Result<Vec<SearchResult>> {
    let http = client();
    // DuckDuckGo occasionally rate-limits or resets connections: fall back to its lite endpoint.
    let main = ddg_page(&http, "https://html.duckduckgo.com/html/", query).await.map(|html| parse_ddg_html(&html));
    if let Ok(results) = &main {
        if !results.is_empty() {
            return main;
        }
    }
    match ddg_page(&http, "https://lite.duckduckgo.com/lite/", query).await {
        Ok(html) => Ok(parse_ddg_lite(&html)),
        Err(lite_error) => main.or(Err(lite_error)),
    }
}

async fn ddg_page(http: &reqwest::Client, url: &str, query: &str) -> Result<String> {
    Ok(http.post(url).form(&[("q", query)]).send().await?.error_for_status()?.text().await?)
}

fn selector(css: &str) -> Selector {
    Selector::parse(css).expect("static selector is valid")
}

fn clean_text(el: scraper::ElementRef) -> String {
    el.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")
}

/// DuckDuckGo wraps links as `//duckduckgo.com/l/?uddg=<encoded url>`.
fn unwrap_ddg_link(href: &str) -> String {
    let absolute = if href.starts_with("//") { format!("https:{href}") } else { href.to_string() };
    url::Url::parse(&absolute)
        .ok()
        .and_then(|u| u.query_pairs().find(|(k, _)| k == "uddg").map(|(_, v)| v.to_string()))
        .unwrap_or(absolute)
}

fn parse_ddg_html(html: &str) -> Vec<SearchResult> {
    let doc = Html::parse_document(html);
    let (result_sel, link_sel, snippet_sel) = (selector(".result"), selector("a.result__a"), selector(".result__snippet"));
    doc.select(&result_sel)
        .filter(|r| !r.value().classes().any(|c| c == "result--ad"))
        .filter_map(|r| {
            let link = r.select(&link_sel).next()?;
            Some(SearchResult {
                title: clean_text(link),
                url: unwrap_ddg_link(link.value().attr("href")?),
                snippet: r.select(&snippet_sel).next().map(clean_text).unwrap_or_default(),
            })
        })
        .collect()
}

fn parse_ddg_lite(html: &str) -> Vec<SearchResult> {
    let doc = Html::parse_document(html);
    let link_sel = selector("a.result-link");
    let links = doc.select(&link_sel);
    let snippets: Vec<String> = doc.select(&selector("td.result-snippet")).map(clean_text).collect();
    links
        .enumerate()
        .filter_map(|(i, link)| {
            Some(SearchResult {
                title: clean_text(link),
                url: unwrap_ddg_link(link.value().attr("href")?),
                snippet: snippets.get(i).cloned().unwrap_or_default(),
            })
        })
        .collect()
}

async fn searxng(base_url: &str, query: &str) -> Result<Vec<SearchResult>> {
    let url = format!("{}/search", base_url.trim_end_matches('/'));
    let res: Value = client()
        .get(url)
        .query(&[("q", query), ("format", "json")])
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let Some(items) = res["results"].as_array() else { bail!("Unexpected SearXNG response") };
    Ok(items
        .iter()
        .map(|r| SearchResult {
            title: r["title"].as_str().unwrap_or_default().to_string(),
            url: r["url"].as_str().unwrap_or_default().to_string(),
            snippet: r["content"].as_str().unwrap_or_default().to_string(),
        })
        .collect())
}

pub async fn fetch(args: &Value) -> ToolOutput {
    let url = try_arg!(arg_str(args, "url")).trim().to_string();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return ToolOutput::error("Only http(s) URLs are supported");
    }
    match fetch_text(&url).await {
        Ok((title, text)) => {
            let chars = text.len();
            ToolOutput::ok(text, json!({ "url": url, "title": title, "chars": chars }))
        }
        Err(e) => ToolOutput::error(format!("Failed to fetch {url}: {e}")),
    }
}

async fn fetch_text(url: &str) -> Result<(String, String)> {
    let res = client().get(url).send().await?.error_for_status()?;
    let content_type = res
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let bytes = res.bytes().await?;
    let bytes = &bytes[..bytes.len().min(MAX_FETCH_BYTES)];

    if content_type.contains("html") || content_type.is_empty() {
        let html = String::from_utf8_lossy(bytes);
        let title = Html::parse_document(&html)
            .select(&selector("title"))
            .next()
            .map(clean_text)
            .unwrap_or_default();
        let text = html2text::from_read(bytes, TEXT_WRAP_WIDTH);
        Ok((title, text))
    } else if content_type.starts_with("text/") || content_type.contains("json") || content_type.contains("xml") {
        Ok((String::new(), String::from_utf8_lossy(bytes).to_string()))
    } else {
        bail!("Unsupported content type: {content_type}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ddg_html_results() {
        let html = r#"<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&rut=x">Example <b>A</b></a>
            <a class="result__snippet">Snippet  text</a></div>
            <div class="result result--ad"><a class="result__a" href="https://ads.example">Ad</a></div>"#;
        let results = parse_ddg_html(html);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].url, "https://example.com/a");
        assert_eq!(results[0].title, "Example A");
        assert_eq!(results[0].snippet, "Snippet text");
    }

    #[test]
    fn parses_ddg_lite_results() {
        let html = r#"<table><tr><td><a class='result-link' href="https://tauri.app/">Tauri</a></td></tr>
            <tr><td class='result-snippet'> Build apps </td></tr></table>"#;
        let results = parse_ddg_lite(html);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].snippet, "Build apps");
    }
}
