# Recording plan

Total: about 1 minute 30 seconds. The times are a guide. Speak at your normal speed.

The failure demo itself needs about 45 seconds. So you start it **early**, and you talk while it runs.

## Before recording

1. Start Docker Desktop. Close heavy apps, and turn off notifications.
2. Start with clean data. **This deletes the old demo jobs:**
   ```bash
   docker compose down -v
   ```
   ```bash
   docker compose up --build -d --wait
   ```
3. Open http://localhost:8021 in full screen (F11), 1920 x 1080, zoom 100%. Choose light or dark mode.
4. On the **System map**, check that **Workers up** says **3 of 3**, and that no box is red.
5. Do one full practice run. Look at the seconds on the button. A slower laptop needs more time. Change the plan if you must.
6. Then repeat step 2, so the numbers start at zero.
7. Open the **Jobs** page. Choose **Report** and leave both checkboxes empty.

## The plan

| Time | Click or show on screen | Line of the speech |
|---|---|---|
| 0:00 – 0:08 | **Jobs** page. Do not click yet. | "You ask an AI app to write a report..." |
| 0:08 – 0:22 | Still the Jobs page. | "Think of a busy restaurant..." |
| 0:22 – 0:40 | Click **Send job** when you say "The API saves the job". The bar moves live. After it says Completed, click the row to show the trace. | "My project works the same way..." |
| 0:40 – 0:58 | Open **System map**. Click **Run failure demo** when you say "Now I send many jobs". A worker turns red about 6 seconds later, then RabbitMQ about 4 seconds after that. | "Now I send many jobs, and I break things..." |
| 0:58 – 1:10 | API 1 turns red, about 20 seconds after the click. Point at the number **Waiting in RabbitMQ**, and see it go down. | "Then I stop one API server..." |
| **Cut here** | Wait without talking until **CHECK PASSED** appears, about 42 seconds after the click. Cut the waiting time when you edit. | (silence) |
| 1:10 – 1:22 | Point at **CHECK PASSED**, then at "120 accepted = 105 completed + 15 failed and refunded". | "At the end, a check looks at every job..." |
| 1:22 – 1:32 | Stay on the result. Then open **Analytics** for the last sentence. | "With more users..." and "I learned one thing..." |

The numbers 105 and 15 come from the default settings: 120 jobs, and every 8th job is made to fail. If you change `DEMO_JOBS`, they change too. Read the numbers on your own screen.

**No cut in the video?** Then click **Run failure demo** earlier, when you say "My project works the same way", and skip the Jobs page.

## Nice extra shots

- The story in the logs, in a second window. Look for `delivered again` and `already finished, skipping the copy`:
  ```bash
  docker compose logs -f --no-log-prefix worker-1 worker-2 worker-3 ops
  ```
- Jobs page: check **Send the request twice**, and send. It says "Different jobs created: 1".
- Jobs page: check **Make the model fail**. The credits go down, and come back.
- The same demo in the terminal: `npm run demo`.

## If something goes wrong

| Problem | What to do |
|---|---|
| The page does not open | Run `docker compose ps`. Every line must say "healthy". If not, run the start command again |
| "port is already allocated" | Another program uses the port. Put `PORT=8022` (or `RABBITMQ_UI_PORT=15673`) in `.env`, and start again |
| A box stays red | Click **Start everything**, and wait 10 seconds |
| The chaos buttons do nothing | Look at `docker compose logs ops`. If it says it cannot reach Docker, you may use rootless Docker. Use `docker compose kill worker-1` by hand |
| "The demo stopped: ..." | Click **Start everything**, wait, and run it again |
| CHECK FAILED | Do not hide it. Read the red line, and save the logs: `docker compose logs > logs.txt` |
| "Not enough credits" on the Jobs page | Alice starts with 100 credits. Choose **bob**, or start with clean data (step 2) |
| Everything is slow | Use the lite profile from the README. Its demo sends 80 jobs in place of 120 |
