# to-done phase sessions share one contract across runtimes

to-done runs each phase session either on this machine or in a sandbox, and both runtimes meet one contract: the loop declares everything the agent tools read besides their binaries (their config, credentials, environment and permission policy, with one GitHub identity per run), and the runtime supplies only binaries and local services. Each run uses one skills tree, fixed when it starts and handed to the agents rather than baked into the sandbox image. A host run that simply drops the container would inherit the user's personal settings, logins and live skills, so the same prompt would meet a different agent on each machine.

## Considered Options

- **The host as the container without its restrictions, using the user's own settings.** Rejected: runs would depend on personal config, and the run would write into the user's tool config.
- **Redirecting the agent tools through a fake home directory.** Rejected: the home directory belongs to the project's own tools, which the host runtime exists to provide.
- **A strict environment allowlist.** Rejected: it breaks the project tools on the host.
- **Skills baked into the sandbox image.** Rejected: the loop and the agents then ran different skills, and every skills change cost a rebuild.

## Consequences

- The host runtime is not a security boundary; each runtime states what it leaves shared.
- A run supports only the providers its secrets declare.
