# Voice input (local)

Streaming voice input for the DSH composer: a microphone button right before
the **Send** action records speech, streams it to a local
[GigaAM-v4](https://huggingface.co/ai-sage/GigaAM-v4) speech-to-text server,
and inserts the transcript into the input field — partial results appear live
while you speak.

## Where it lives

- **Composer control** — the `conversation.input.activity` seat, right after
  the model selector and before the submit action. It is a filled 34 px
  circle the size of Send, drawn from the same theme tokens. Click to start
  (the button turns red and pulses), click again to stop and transcribe,
  **Escape** discards the recording and restores the draft. The occupant
  stays compact and never expands the toolbar.
- **Host proxy** — this bundle's Host half owns the `/voice-input-local/ws`
  WebSocket upgrade route on the GUI's own web server.
- **Check connection** — a button on the plugin's settings page. The page sends
  the drafted URL and token to `/voice-input-local/check` (an admitted Host
  route), the Host asks the recognizer's `/ready` endpoint and then opens a
  real stream handshake with the token, and the page shows the verdict:
  connected (with latency), wrong token, model still loading, stream slot busy,
  unreachable, or timeout. Nothing is streamed and the probe closes at once.

## How the pieces talk

The browser never learns the recognizer address or its token:

```
browser (client.js)                    Host (index.js)                 gigaam-v4-stt
────────────────────────               ───────────────────────         ─────────────
mic → AudioWorklet                     webServer.registerUpgrade(      FastAPI
  → PCM16 16 kHz mono, 100 ms           '/voice-input-local/ws')       WS /v1/ws
WebSocket ws://<gui-origin>/     ───►  connection.admitConnection  ──► binary PCM16
  /voice-input-local/ws                (the /api credential +          frames
binary frames up                       Host/Origin checks)            ◄── {"type":"partial",
{"type":"flush"} on stop        ◄──►  relay, limits, duration   ──►        "text": delta}
partial → draft (live)                 cap, teardown                   flush → {"type":"final",
final  → draft (replace)                                              "text": full}
```

- The browser socket is admitted with the same browser credential and
  Host/Origin checks the `/api` RPC channel uses, so a page without the
  harness credential cannot reach the proxy — and the recognition server,
  which has no authentication of its own, is reachable only through the Host.
- Partial messages carry **incremental** deltas (they concatenate into the
  utterance, per the server's own streaming example); the client joins them
  onto the draft captured at record start, throttled to ~150 ms. The `final`
  message carries the full post-processed text and replaces the dictated run.
- Hard limits on the Host leg: concurrent sessions (`maxSessions`, default 2),
  frame size (`maxFrameBytes`, default 64 KiB), session duration
  (`maxDurationMs`, default 10 min), and a queue cap while the upstream
  connects.

## Configuration

The plugin has its own page in **Plugins → dsh-voice-input-local → row
configuration**, and the same page is contributed as a **Settings → Voice input
(local)** section, so the values stay reachable when the Plugins tab has not
been opened.

The page has two independent parts:

- **Recognizer URL** — a volatile Config field. The Host commits a saved value
  into the running plugin without a remount, so the next recording uses it and
  the proxy keeps serving existing sessions. An emptied field clears the
  override, so the row falls back to the default from the bundle patch. A Config
  entry with no volatile field never reaches the settings namespace, which is
  why the page would report itself unavailable if that ever regressed.
- **Auth (optional)** — the recognizer's own `API_TOKEN`, kept in the **DSH
  credential store** under the reference `VOICE_INPUT_LOCAL_TOKEN`, never in the
  profile configuration. The field is write-only: the page learns only whether a
  token is stored, its source layer, and a masked preview, and the value is
  resolved per connection, so a rotated token reaches the next recording without
  a restart. The equally named environment variable is the ambient fallback (and
  the way to keep the secret out of the profile entirely); **Remove** deletes the
  stored value so that fallback applies again.

All fields live in the `voice-input-local` plugin row; the URL and token stay
Host-side:

| Field | Default | Meaning |
|---|---|---|
| `url` | `ws://example.com/v1/ws` | Recognizer streaming endpoint. Volatile; edited by **Recognizer URL**. |
| *(credential)* `VOICE_INPUT_LOCAL_TOKEN` | unset | The recognizer's own auth: the `token` query parameter used when the server runs with `API_TOKEN`. Stored in the credential store (or supplied by the environment variable of the same name), never in the config document; edited by **Auth (optional)**. |
| `futureContextMs` | `320` | Streaming lookahead: 160 / 320 / 640. |
| `sampleRate` | `16000` | PCM rate announced to the server. |
| `channels` | `1` | PCM channel count. |
| `maxSessions` | `2` | Concurrent browser recordings this Host serves. |
| `maxDurationMs` | `600000` | Hard cap on one recording. |
| `maxFrameBytes` | `65536` | Largest accepted binary audio frame. |

Saving the page commits the value live (the volatile path), so a new URL or
token applies to the next recording without a manual toggle.

## Requirements and limits

- **Browser microphone access requires a secure context**: open the GUI over
  `localhost`/`127.0.0.1` or HTTPS. Over plain HTTP from another machine the
  button reports the microphone as unavailable.
- Do not type in the composer while dictating: the draft is rewritten on every
  partial update, so manual edits made during a recording are overwritten by
  the next partial (the final transcript always replaces the dictated run).
- The GigaAM server serializes inference and allows one stream at a time
  (`MAX_STREAMS=1`); a second concurrent recording is refused with a "busy"
  error.
- Hiding the page or unmounting the plugin cancels the recording and releases
  the microphone and both sockets.

## Connection check

The button probes exactly what the page is about to save, so a typo in the URL
or a stale token is reported before the first recording:

1. A readiness `GET` on the same server — reachability and model readiness (503
   means the model is still loading). The path is derived from the configured
   stream URL so a reverse-proxy prefix works: `…/stt/v1/ws` probes
   `…/stt/ready`, `…/stt/ws` and `…/stt/stream` probe `…/stt/ready`, and the
   origin root `/ready` is tried as a fallback.
2. A real `WebSocket` handshake against `/v1/ws` with the drafted token, then
   an immediate close. The GigaAM server accepts and then reports an occupied
   slot, so an accepted stream that stays silent counts as healthy; a refused
   handshake (403) is reported as a token problem, and 1013 as busy.

## Verified

Unit tests (`node --test test/`, 29 tests): the upstream URL builder,
control-frame parsing, the relay over real `ws` sockets — binary audio uplink,
messages queued before the upstream opens, recognition downlink, `flush`
pass-through, teardown on browser disconnect, the frame-size guard, the duration
cap, and a final transcript followed by the recognizer close ending without an
error — plus the connection probe against a fake HTTP+WS recognizer (healthy,
refused token, model loading, busy slot, unreachable), the volatile Config
unwrapping, the token resolution chain (explicit draft, credential store, no
service, failing store), both settings surfaces (row page `{state, mutate}` and
Settings section with a plugin-owned form), the write-only token field (status,
save into the credential store, remove), the check button payload, and packaging
guards (every bare Host import declared and pinned exactly).

Observed live on the running Host:

- the plugin row activates, its Config schema loads, and the
  `conversation.input.right` seat reports this bundle's occupant as active;
- an unauthenticated or wrongly credentialed WebSocket upgrade to
  `/voice-input-local/ws` is dropped (the same silent rejection the shipped
  `/api/remote.mux` route gives);
- with the browser credential the upgrade completes, and a full round trip
  through the proxy reaches the configured GigaAM server: 2 s of streamed
  PCM16 silence plus `flush` returns `{"type":"final","text":""}` and both
  legs close cleanly;
- `POST /voice-input-local/check` answered `{"ok":true,"latencyMs":352}` against
  the real recognizer, `{"code":"unreachable"}` for a bad port,
  `{"code":"bad-config"}` for a malformed URL, `{"code":"timeout"}` for a
  filtered port, and 405 for a GET;
- a recognizer mounted under a path prefix was probed end to end through the
  running Host: `ws://127.0.0.1:<port>/stt/v1/ws` with no token answered
  `{"code":"auth"}` (the fake server refused the handshake with 403) and the
  same URL with the right draft token answered
  `{"ok":true,"latencyMs":352}`.

Live behavior to check by hand (needs a real microphone): the button states,
the live partial feed, and the final transcript.

## Install and package layout

Install with **Plugins → Add plugin** (this directory) or point
`plugin_manager` `install_bundle` at it.

| File | Role |
|---|---|
| `index.js` | Host half: upgrade route, admission, relay, limits, Config. |
| `client.js` | Browser half: composer control, capture, streaming, draft push. |
| `cordis.patch.yml` | One Host row named `voice-input-local`. |
| `locale/*.json` | Plugin-manager display metadata (en, ru). |
| `icon.svg` | Plugin icon. |
| `test/` | Behavioural tests for both halves. |
| `package.json` `dependencies` | Exact pins for the two libraries the Host half imports (`ws` 8.23.1, `@deepseek-ai/schemastery` 3.19.0), so a clean install resolves them. Verified by a clean-room check: the package copied without `node_modules`, `pnpm install --prod`, then importing `index.js`. `test/packaging.test.mjs` fails if a bare Host import is undeclared or a version is not pinned exactly. `node_modules/` symlinks in this checkout are only a local development shortcut. |
