import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import type { SearchHit } from "../../lib/types";

/** Short pause after typing before searching, so each keystroke doesn't hit the database. */
const DEBOUNCE_MS = 80;

/** Searches chats as the query changes; stale responses are ignored. */
export function useChatSearch(query: string) {
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const latestRequest = useRef(0);

  useEffect(() => {
    const trimmed = query.trim();
    const request = ++latestRequest.current;
    if (!trimmed) {
      setHits([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = setTimeout(async () => {
      const results = await api.searchChats(trimmed).catch(() => [] as SearchHit[]);
      if (request !== latestRequest.current) return;
      setHits(results);
      setLoading(false);
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  return { hits, loading };
}
