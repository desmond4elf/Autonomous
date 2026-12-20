# Privacy

Autonomous runs locally on your computer.

- **Local storage.** Chats, settings and the optional n8n connection are stored in the app's per-user data folder (`autonomous.db` and a few JSON files). The n8n API key is stored encrypted with the operating system's keychain.
- **No telemetry.** Autonomous does not send telemetry, analytics or usage data to the developers.
- **Network connections.** Autonomous only connects to:
  - the AI provider endpoint you configure in Settings, to send your chat requests;
  - your n8n instance, if you configure one;
  - GitHub Releases, to check for and download updates (this can be turned off in Settings > Updates).

Nothing else is sent anywhere unless you, or the person installing or operating the app, specifically request it.
