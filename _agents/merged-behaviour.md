# Where the merged behaviour came from

The pool was extracted from two servers, `task_server` and `kanban_server`, which each kept a copy.

- The reconcile queue (`running`, `queue`, `syncSoon`, `flush`) is `task_server`'s. Without it, two syncs
  interleaving both spawn a child for the same edited server and the second orphans the first — a live
  process with nothing holding a handle to close it. `kanban_server` had that race when the two were merged.
- The per-run server scoping is `kanban_server`'s idea with `task_server`'s signature.
- Both did `import { db }` and read an `mcp_servers` table. The pool asks for its rows through `load`
  instead.
- Both handed a stdio child all of `process.env`. The permissive default is kept on purpose: narrowing it
  breaks any server that quietly depends on a variable the allowlist does not name.
