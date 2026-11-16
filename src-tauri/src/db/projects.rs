use super::{Db, new_id, now_ms};
use anyhow::{Result, anyhow};
use rusqlite::{Row, params};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub root_path: String,
    pub instructions: String,
    /// Hidden projects are kept (with their chats) but tucked away in the sidebar.
    pub hidden: bool,
    pub created_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInput {
    pub name: String,
    pub root_path: String,
    pub instructions: String,
}

fn from_row(row: &Row) -> rusqlite::Result<Project> {
    Ok(Project {
        id: row.get("id")?,
        name: row.get("name")?,
        root_path: row.get("root_path")?,
        instructions: row.get("instructions")?,
        hidden: row.get::<_, i64>("hidden")? != 0,
        created_at: row.get("created_at")?,
    })
}

impl Db {
    pub fn list_projects(&self) -> Result<Vec<Project>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT * FROM projects ORDER BY created_at ASC")?;
        let rows = stmt.query_map([], from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn get_project(&self, id: &str) -> Result<Project> {
        self.conn()
            .query_row("SELECT * FROM projects WHERE id = ?1", [id], from_row)
            .map_err(|_| anyhow!("Project not found"))
    }

    pub fn create_project(&self, input: ProjectInput) -> Result<Project> {
        let project = Project {
            id: new_id(),
            name: input.name.trim().to_string(),
            root_path: input.root_path.trim().to_string(),
            instructions: input.instructions,
            hidden: false,
            created_at: now_ms(),
        };
        self.conn().execute(
            "INSERT INTO projects (id, name, root_path, instructions, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![project.id, project.name, project.root_path, project.instructions, project.created_at],
        )?;
        Ok(project)
    }

    pub fn update_project(&self, id: &str, input: ProjectInput) -> Result<Project> {
        self.conn().execute(
            "UPDATE projects SET name = ?2, root_path = ?3, instructions = ?4 WHERE id = ?1",
            params![id, input.name.trim(), input.root_path.trim(), input.instructions],
        )?;
        self.get_project(id)
    }

    pub fn set_project_hidden(&self, id: &str, hidden: bool) -> Result<Project> {
        self.conn()
            .execute("UPDATE projects SET hidden = ?2 WHERE id = ?1", params![id, hidden as i64])?;
        self.get_project(id)
    }

    pub fn delete_project(&self, id: &str) -> Result<()> {
        self.conn().execute("DELETE FROM projects WHERE id = ?1", [id])?;
        Ok(())
    }
}
