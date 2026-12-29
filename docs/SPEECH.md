# Speech

Word count: 229 words (about 1.5 minutes)

You ask an AI app to write a report. You pay for it. Then the server crashes. Is your report lost? Did you pay for nothing?

Think of a busy restaurant. The waiter writes your order on paper. If one cook goes home, another cook takes the paper. Your order is not lost, and you pay once.

My project works the same way. It is a small platform for AI jobs. The gateway checks who you are. The API saves the job. A queue holds it, and workers do the job. You see the progress live. Here the AI model is simulated, but the crashes are real.

Now I send many jobs, and I break things. First, I kill a worker. Its jobs go to the other workers. Next, I restart the message broker. New jobs wait safely in the database. Then I stop one API server. The gateway uses the other one.

At the end, a check looks at every job. All accepted jobs are finished. Each one has one result, or the credits are back. Some jobs started twice, but the user paid once.

With more users, I add more workers first, because the model is the slow part. After that, I need copies of the database and the broker.

I learned one thing. You can't stop failures. But you can make it safe to try again.

## 30-second version

Word count: 82 words

What happens to your paid AI job when a server crashes?

I built a small platform to find out. Jobs wait in a queue, and workers do them. Then, under load, I kill a worker, restart the message broker, and stop an API server.

At the end, a check looks at every job. Each one finished once for the user, or the credits came back.

I learned one thing. You can't stop failures. But you can make it safe to try again.
