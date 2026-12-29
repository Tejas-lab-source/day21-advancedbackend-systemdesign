import { config } from '../shared/config.ts';
import type { Redis } from '../shared/redis.ts';

// Token bucket: each user has a bucket of tokens. A request takes one. The bucket fills again over time.
// It is a Lua script because Redis runs a script as one step, so two gateways can never both take the last token.
const TAKE_TOKEN = `
local rate, burst = tonumber(ARGV[1]), tonumber(ARGV[2])
local time = redis.call('TIME')
local now = tonumber(time[1]) + tonumber(time[2]) / 1000000
local bucket = redis.call('HMGET', KEYS[1], 'tokens', 'at')
local tokens = tonumber(bucket[1]) or burst
tokens = math.min(burst, tokens + (now - (tonumber(bucket[2]) or now)) * rate)
local allowed = tokens >= 1
if allowed then tokens = tokens - 1 end
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'at', tostring(now))
redis.call('EXPIRE', KEYS[1], 60)
return allowed and 1 or 0`;

export async function isAllowed(
  redis: Redis, user: string, rate = config.rateLimitPerSecond, burst = config.rateLimitBurst,
): Promise<boolean> {
  try {
    return (await redis.eval(TAKE_TOKEN, {
      keys: [`rate:${user}`],
      arguments: [String(rate), String(burst)],
    })) === 1;
  } catch {
    // Redis is down. We choose to let people work without a limit instead of blocking everybody.
    return true;
  }
}
