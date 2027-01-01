# Add an ACP provider

Open **Settings → Providers → Add provider** on the machine that will run the agent.
Under **More agents**, choose an agent from the [ACP Registry](https://agentclientprotocol.com/get-started/registry)
or set up a local command. The agent runs on the selected server, including when you
connect from another computer. Only install and run agents you trust.

## Use an installed command

To use [MiniMax Code](https://github.com/MiniMax-AI/minimax-code) installed on the server,
first sign in with its CLI there. Then choose **Set up manually → Run a local command**.

1. Enter a display name such as **MiniMax Code**.
2. Enter `mcode` in **Command**. If the server cannot find it on `PATH`, use the full executable path.
3. Choose **Add argument** and enter `acp` in the first row.
4. Choose **Add provider** and select the new provider in the model picker.

For other agents, use the command that speaks the Agent Client Protocol over standard
input and output. Each row is one literal argument. Keep spaces inside a row and omit
shell quotes, pipes and variable expansion. On Windows, if a launcher requires a shell,
enter its underlying executable (for example, `node.exe`) and add the script path as
the first argument.

## Choose a registry agent

Search by name, ID, author or description. Review the agent's source and license before
clicking **Choose**. This prepares a compatible distribution on the server. Confirm the
display name, then click **Add provider**. If you already know the ID, use **Set up
manually → Enter a registry ID**. In that form, **Advanced settings → Command override**
lets you use an executable you already have with the registry's arguments and environment.

The server uses `curl` to read the official registry over HTTPS. It prefers a binary for
the server's platform, then an npm package, then a Python package. Archives require
`tar` (`bsdtar` for ZIP files on Linux). Package installs require `npm` or `uv` on the
server. Bloodcode checks the download's SHA-256 when provided and installs under
`<Bloodcode home>/tools/<agent-id>/<version>/`. Instances of the same agent share an
installation when they use the same distribution. Bloodcode honors a saved
`distribution` of `binary`, `npx` or `uvx` and keeps each package available separately.

Choose **Prepare agent** on the provider's settings page to install an update. A failed
update leaves the previous installation selected. **Edit configuration** changes the
command, arguments, registry ID or sign-in method without replacing the provider instance.

## Sign in and start a thread

Select the new provider in **Settings → Providers**. If the agent advertises an
interactive sign-in method, choose **Sign in**. For browser sign-in, check the
destination and choose **Open browser** to continue. **Cancel** ends the request.
The agent keeps its own credentials. Signing in ends active sessions that share
this command and account, so finish any work in progress first.

For terminal sign-in, use the agent's CLI on the server. For API keys, set the
required variables under **Environment** and mark them as sensitive. Keep keys out
of command arguments. You can enter a preferred authentication method ID under
**Advanced settings → Sign-in method**. The ID selects a method and is separate
from the credential.

**Rescan** checks the connection. Bloodcode negotiates ACP v2 preview or v1. Some agents
report their models only when you start a session. Choose **Provider default** for the
first prompt, or add a known model ID under **Custom models**. Agent commands appear in
the `/` menu and skills in the `$` menu for that workspace. The agent controls its own
sandbox. Check its permissions before relying on supervised approvals.

## Check the integration

In an [isolated development environment](../README.md#build-and-check-the-source), use a
built server and an unused loopback port. These checks use stand-ins for the agent,
model, registry and package managers.

```sh
node tools/acp-check.mjs PATH_TO_SERVER PORT
node tools/acp-check.mjs PATH_TO_SERVER PORT --v2
node tools/acp-registry-check.mjs PATH_TO_SERVER PORT
```
