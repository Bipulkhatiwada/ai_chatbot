# AI Chatbot Backend

## Install

```bash
npm install
```

## Add Groq API key

Create or update `.env` and set:

```
GROQ_API_KEY=your_groq_api_key_here
```

Get your key at https://groq.com

## Run

```bash
npm start
```

## Deploy (Render)

1. Push this repo to GitHub.
2. Create a new Render Web Service from the repo root.
3. Render will detect render.yaml. Add the `GROQ_API_KEY` in the Render dashboard.
4. Deploy and use the provided Render URL for the WebSocket client.

# ai_chatbot

Create Render Web Service

Go to Render → New → Web Service.
Connect your GitHub repo.
Render will detect render.yaml automatically.
Set env vars on Render

Add GROQ_API_KEY in the Render dashboard (use the new key).
(Optional) GROQ_MODEL=llama-3.1-8b-instant
Update the app WebSocket URL

Use the Render URL (e.g. wss://your-app.onrender.com/ws).
