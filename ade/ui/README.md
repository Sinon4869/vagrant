# Vagrant shadcn Workbench

React 19, Vite, Tailwind CSS 4 and shadcn/ui. Workspaces, status badges, dialogs,
tabs, scroll areas and controls use local shadcn components backed by Radix.
The repository still serves the same loopback ADE API. The existing editor,
terminal and inline-review widgets are mounted in React and share the theme;
their runtimes were not replaced.

## Build and test

From the Vagrant checkout:

```sh
npm --prefix ade/ui ci
npm --prefix ade/ui test
node ade/server.mjs /path/to/your/repository
```

Open http://127.0.0.1:4312. The ADE server and Electron launcher load the Vite
production bundle when it is built. A bare checkout without that bundle can
still serve the previous no-build UI. For iterative frontend work, use
`npm --prefix ade/ui run dev` (Vite build watch) beside the ADE server.
Do not expose the server or proxy it to the public internet. It is a private
development workbench.

The build output and dependencies are not checked in. Tests cover mounting the
built React app, the shadcn dialog and tabs, sending a prompt to a deterministic
Pi fixture, the event stream and resulting diff. They use a DOM test runner,
not a real desktop browser or a real provider account.

## Upstream

The components under `src/components/ui/` are adapted from the
[shadcn/ui New York registry](https://github.com/shadcn-ui/ui/tree/c666d3cf934de461faf5ebfb24717cf06ab3bbd5/apps/v4/registry/new-york-v4/ui).
Imports were adapted to Vagrant's local aliases; [upstream license](SHADCN-LICENSE.md)
is retained. The workbench layout, theme tokens and component composition
are Vagrant code.
