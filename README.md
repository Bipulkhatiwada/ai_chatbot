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
