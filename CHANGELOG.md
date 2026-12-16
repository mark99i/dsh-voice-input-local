# Changelog

## 1.3.1

- The plugin's display title is now **Voice input** / **Голосовой ввод** — the
  "local" qualifier is gone from the Plugins page, the Settings section and the
  plugin market entry.

## 1.3.0

- Tested with **DSH 0.2.2-rc.5** and **DSH 0.3.0-rc.2**; the plugin declares no
  DSH version requirement (`engines.dsh: *`). DSH 0.3.0 authenticates routes in
  the web server (`auth: 'required'`) and dropped the connection's manual
  `admitConnection`/`requestRejection` API: the Host half detects which release
  it runs on, relies on the web server's admission and checks the owner Peer on
  0.3.0, and keeps its own gate on 0.2.x. Both routes now declare
  `auth: 'required'`.
- Dependencies are ranges, not exact pins: `ws ^8.23.2` and
  `@deepseek-ai/schemastery ^3.20.0`.
- The connection check sends the stored token to the readiness endpoint as
  `Authorization: Bearer`: a GigaAM server with `API_TOKEN` now guards `/ready`
  too, so a valid token used to be reported as refused before the stream
  handshake. Open servers ignore the header.

## 1.2.1

- Saving the token works again: the credential Remote needs the `remote`
  service injected alongside `remote.credentials` (`cannot get property "remote"
  without inject`).
- The connection check understands a recognizer behind a reverse-proxy path
  prefix: the readiness probe is derived from the configured stream path
  (`/stt/v1/ws` probes `/stt/ready`, `/stt/ws` and `/stt/stream` probe
  `/stt/ready` too), with the origin root `/ready` as a fallback, while the
  WebSocket handshake still uses the configured URL as-is.

## 1.2.0

- The recognizer token moved out of the plugin configuration into the **DSH
  credential store** (`VOICE_INPUT_LOCAL_TOKEN`), with the environment variable
  of the same name as the ambient fallback. The settings page edits it as a
  write-only field and shows only presence, source, and a masked preview; the
  token is resolved per connection, so a rotation needs no restart. The profile
  patch no longer carries the secret.
- The **Check connection** probe uses a typed draft token when there is one and
  the stored credential otherwise, so it tests exactly what the next recording
  would use.

## 1.1.0

- Settings page in two places: the plugin row in **Plugins** (`plugins.row.config`)
  and a **Settings → Voice input** section (`settings.section`), both
  editing the same volatile `url` / `token` fields through the Host settings
  service (revision-fenced writes, `unset` for an emptied field).
- **Check connection** button: the page asks the Host to probe the drafted
  values — the recognizer's `/ready` endpoint, then a real WebSocket handshake
  with the token — and reports connected (with latency), refused token, model
  still loading, busy stream slot, unreachable, or timeout.
- Default recognizer URL is now `ws://example.com/v1/ws`; the address and the
  token stay on the Host and are never sent to the browser.
- Recognition ends cleanly: a `final` transcript followed by the recognizer
  closing its leg is no longer reported as an error, on either half.
- Packaging: `ws` 8.23.1 and `@deepseek-ai/schemastery` 3.19.0 are declared as
  exact dependencies (clean-room install verified), and `meta.detail` points at
  `docs/DETAIL.md`.

## 1.0.0

- Microphone button in the composer (`conversation.input.activity`): captures
  PCM16 16 kHz mono through an AudioWorklet and streams it to the Host proxy at
  `/voice-input-local/ws`, which relays it to a local GigaAM-v4 server.
- Partial transcripts update the draft live; the final transcript replaces the
  dictated run; Escape or hiding the page discards the recording.
