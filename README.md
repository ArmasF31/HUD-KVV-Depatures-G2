# KVV Departures for Even G2 Smart Glasses

A real-time head-up transit departure board for the **Even Realities G2 smart glasses**, displaying live tram, bus, and light rail departures in Karlsruhe (KVV) directly in your line of sight.

---

## Architecture

```
Even Realities G2 Glasses
         │
         ▼
 ┌──────────────┐          ┌──────────────────────┐
 │  Departures  │ ───────> │  Karlsruhe EFA API   │ ───> Live Transit Data
 │  Web Plugin  │          │  (Direct/CORS Proxy) │
 └──────────────┘          └──────────────────────┘
```

* **The Glasses Plugin** runs on the Even G2 smart glasses as a WebView-based app using the Even Hub SDK. It queries the local host GPS location to resolve the nearest transit stop and renders real-time schedules on the glasses' monochrome HUD.
* **The Transit Interface** directly queries the KVV (Karlsruher Verkehrsverbund) EFA XML/RapidJSON interfaces. It implements automated proxy fallback strategies (using `corsproxy.io` and CodeTabs proxies) to run reliably inside sandboxed mobile WebViews.

---

## Features

- **GPS Auto-Stop Selection**: Automatically queries the nearest stops in a 1km radius using the host's location services.
- **Optimized HUD Layout**: Custom three-column display structure (Line | Destination | Time) designed for the G2's 576×288px resolution to maximize readability.
- **On-Glasses Stop Selector**: Switch between your checked station presets directly using glasses touchpad gestures without needing to pull out your phone.
- **Intelligent Text Shortening**: Smart cleanup algorithms automatically shorten long destination names (e.g., *Karlsruhe Hauptbahnhof* → *KA Hbf*) to prevent wrapping.
- **Offline Caching**: Locally caches your last resolved location to provide instantaneous load-ups before fresh GPS coordinates are retrieved.
- **Mobile Companion UI**: An interactive configuration web interface to manage station presets, toggle between GPS Auto or Manual mode, and view GPS details.

---

## ⚙️ Touchpad Controls on G2

Interact with the plugin directly on your glasses using the touchpad:

| View | Action | Outcome |
| :--- | :--- | :--- |
| **Departures Board** | **Single Tap** | Instantly refreshes the departures board |
| **Departures Board** | **Double Tap** | Switches to the **Station Selector** view |
| **Station Selector** | **Single Tap** | Cycles (scrolls down) through your checked preset stops |
| **Station Selector** | **Idle (1.5s)** | Confirms selected station, overrides location, and returns to departures |
| **Station Selector** | **Double Tap** | Exits the plugin |

---

## 🚀 Setup & Installation

### 1. Install Dependencies
Ensure you have Node.js installed, then clone the repository and install the npm packages:

```bash
# Navigate to the project directory
cd kvv-departures

# Install package dependencies
npm install
```

### 2. Running the Development Server
Start the Vite development environment:

```bash
npm run dev
```
The local server will spin up on `http://localhost:5173/`.

### 3. Simulating and Sideloading
To test the plugin in the simulator or load it onto real hardware:

* **Even Simulator**:
  Run the Even simulator target pointing at your development server:
  ```bash
  npx @evenrealities/evenhub-simulator http://localhost:5173
  ```
  *(Or run the root `/start-departures.sh` helper script.)*

* **Sideload to Glasses**:
  Run the Even developer CLI and scan the generated QR code using the companion app on your phone:
  ```bash
  npx @evenrealities/evenhub-cli dev
  ```

---

## 📂 Project Structure

```
kvv-departures/
├── src/
│   ├── main.ts         # Even Hub SDK connection, layout rendering, and touchpad handlers
│   └── api.ts          # EFA API request handlers & CORS fallback proxies
├── index.html          # Web companion app structure & glasses viewport config
├── app.json            # SDK manifest specifying network & location permissions
├── package.json        # Dependencies (Even Hub SDK, Vite, TypeScript)
├── tsconfig.json       # TypeScript compiler settings
└── vite.config.ts      # Dev server configurations with reverse-proxy configurations
```

---

## 👥 Contributors

* **[ArmasF31](https://github.com/ArmasF31)** — Project Creator & Lead Developer
* **Antigravity** — AI Coding Assistant by Google DeepMind
* **Claude** — AI Assistant by Anthropic
* **Codex 5.5** — AI Coding Assistant by OpenAI
