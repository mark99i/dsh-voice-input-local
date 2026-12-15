# dsh-voice-input-local

Streaming voice input for the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
composer: a microphone button right after the model selector — just before the
**Send** action — records speech,
streams it through the Host to a local
[GigaAM-v4 STT](https://huggingface.co/ai-sage/GigaAM-v4) server, and inserts
the transcript into the input field — partial results appear live while you
speak. English | [Русский](README.ru.md)

The browser never talks to the recognizer directly: it opens a WebSocket on
the GUI's own origin (`/voice-input-local/ws`), admitted with the same
credential as the `/api` channel, and the plugin's Host half relays audio to
the configured `url` with its `token`. The unauthenticated recognition server
stays unreachable from the page.

## Use

Tested with DSH 0.2.2-rc.5 and 0.3.0-rc.2 (see [docs/DETAIL.md](docs/DETAIL.md#compatibility)).

1. Install the bundle (Plugins → Add plugin → this directory).
2. Open the plugin's page in **Plugins** and set **Recognizer URL** to your
   GigaAM-v4 `/v1/ws` endpoint. If the server runs with `API_TOKEN`, paste it
   into **Auth (optional)** and press **Save token** — it goes into the DSH
   credential store (`VOICE_INPUT_LOCAL_TOKEN`), not into the plugin config; the
   `VOICE_INPUT_LOCAL_TOKEN` environment variable works as a fallback.
   **Check connection** tests the drafted values through the Host before you
   save them.
3. Open the GUI over **localhost or HTTPS** (browser microphone access needs
   a secure context), click the microphone button, allow the microphone,
   speak. Click again to finish — the final transcript replaces the dictated
   run. Escape discards.

## Details

Architecture, configuration table, requirements, limits, and the package
layout: [docs/DETAIL.md](docs/DETAIL.md). Tests: `node --test test/`.

## License

MIT
