# Product brief: Local first AI harness

Product : 

AI harness (meaning a desktop application that runs AI models and give them access to certain tools).

Feature expected :

- Manage Chats & Projects (a Project contains chats, and has a root path)
- Control system prompt per chat
- Handle thoughts of thinking models
- Show tool calls
- Give the basic tools of harnesses to the agent (ex: Bash, read/write files, Web search...)
- Pick model easily => Use Ollama (that runs locally in parallel)
- Setting where we can control available tools
- Setting to control global system prompt
- MCP connecting
- Agent skills
- Generate images with local models
- Setting to control which model is used for image generation
- Tool for the agent to be able to spawn new threads or subagents
- Permission model : read_only, ask_for_write, auto, full_access (auto is another model takes the decision to validate or not)
- Dark / light mode, easily changeable
- Easily copy/paste messages from a chat
- Easily export a chat in Markdown or JSON

Basically trying to build my own version of Codex / Claude Code, aimed at local AI work (privacy friendly).


I am leaving you screenshots you can use for inspiration, I generated them and it's already pretty close to what I envision. Find them at "./visual-reference"


What you can leave out for the v1 :

- MCPs
- Image models
- Agent skills


There is one part I am unclear on : the websearch tool, not sure how we should make that, I was thinking duckduckgo api I think its pretty cheap, I don't intend to pay for anything on this app so I let you figure this out and come back to me.

Also one more thing, in the screenshot I am providing one thing is missing : a switch to enable/disable websearch in a chat.


For technologies, use Rust Tauri React Typescript Tailwind, I let you figure out the other techs.

This will be my daily driver app, make sure it's fast, performant, and has a great UX.
