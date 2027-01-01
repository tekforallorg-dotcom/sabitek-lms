/**
 * Simple in-memory rate limiter
 * 
 * Limitations:
 * - Resets on deploy/restart
 * - Not shared across serverless instances
 * - Good enough for MVP, migrate to Upstash for production scale
 *
 * Who a request is counted against (the signed-in person, or the address for
 * everyone else) is decided in lib/request-identity.ts. Count by address only
 * where nobody is signed in: a school shares one address.
 */

interface RateLimitEntry {
  count: number
  resetAt: number
}

// Store: Map<identifier, RateLimitEntry>
const store = new Map<string, RateLimitEntry>()

// Finished counters are swept every 5 minutes, or every 15 seconds once there
// are many of them. A counter lives for one window (a minute), so the store
// never holds more than about a minute of traffic.
const CLEANUP_INTERVAL = 5 * 60 * 1000
const BUSY_CLEANUP_INTERVAL = 15 * 1000
const BUSY_SIZE = 5000
let lastCleanup = Date.now()

function cleanup() {
  const now = Date.now()
  const interval = store.size > BUSY_SIZE ? BUSY_CLEANUP_INTERVAL : CLEANUP_INTERVAL
  if (now - lastCleanup < interval) return
  
  lastCleanup = now
  for (const [key, entry] of store.entries()) {
    if (entry.resetAt < now) {
      store.delete(key)
    }
  }
}

export interface RateLimitConfig {
  /** Max requests allowed in the window */
  limit: number
  /** Time window in seconds */
  windowSeconds: number
}

export interface RateLimitResult {
  success: boolean
  limit: number
  remaining: number
  resetAt: number
}

/**
 * Check if a request should be rate limited
 * @param identifier - Unique identifier (IP, user ID, etc.)
 * @param config - Rate limit configuration
 */
export function rateLimit(
  identifier: string,
  config: RateLimitConfig
): RateLimitResult {
  cleanup()
  
  const now = Date.now()
  const windowMs = config.windowSeconds * 1000
  const key = identifier
  
  const entry = store.get(key)
  
  // No existing entry or window expired - create new
  if (!entry || entry.resetAt < now) {
    const newEntry: RateLimitEntry = {
      count: 1,
      resetAt: now + windowMs,
    }
    store.set(key, newEntry)
    
    return {
      success: true,
      limit: config.limit,
      remaining: config.limit - 1,
      resetAt: newEntry.resetAt,
    }
  }
  
  // Within window - increment count
  entry.count++
  
  if (entry.count > config.limit) {
    return {
      success: false,
      limit: config.limit,
      remaining: 0,
      resetAt: entry.resetAt,
    }
  }
  
  return {
    success: true,
    limit: config.limit,
    remaining: config.limit - entry.count,
    resetAt: entry.resetAt,
  }
}

/**
 * True when this counter has already used up its allowance. Asking does not
 * count as a use, so it can guard an action that is only counted when it fails
 * (a wrong class code, an unknown invite).
 */
export function isRateLimited(identifier: string, config: RateLimitConfig): boolean {
  const entry = store.get(identifier)
  return !!entry && entry.resetAt >= Date.now() && entry.count >= config.limit
}

/** How many uses this counter has recorded in its current window. Asking does not count. */
export function usedSoFar(identifier: string): number {
  const entry = store.get(identifier)
  return entry && entry.resetAt >= Date.now() ? entry.count : 0
}

/** A counter's current window: how many uses, and when it starts again. Null when nothing is counted. */
export function windowOf(identifier: string): { count: number; resetAt: number } | null {
  const entry = store.get(identifier)
  return entry && entry.resetAt >= Date.now() ? { count: entry.count, resetAt: entry.resetAt } : null
}

// ============================================
// PRESET CONFIGURATIONS
// ============================================

/** Strict: 10 requests per minute (billing, payments) */
export const RATE_LIMIT_STRICT: RateLimitConfig = {
  limit: 10,
  windowSeconds: 60,
}

/** Standard: 30 requests per minute (general API) */
export const RATE_LIMIT_STANDARD: RateLimitConfig = {
  limit: 30,
  windowSeconds: 60,
}

/** AI: 20 requests per minute (expensive operations) */
export const RATE_LIMIT_AI: RateLimitConfig = {
  limit: 20,
  windowSeconds: 60,
}

/** Auth: 5 requests per minute (prevent brute force) */
export const RATE_LIMIT_AUTH: RateLimitConfig = {
  limit: 5,
  windowSeconds: 60,
}

/** One signed-in person reading: 120 requests per minute on each endpoint */
export const RATE_LIMIT_PERSON_READ: RateLimitConfig = {
  limit: 120,
  windowSeconds: 60,
}

/**
 * Reads counted by internet address: 2,000 per minute. A school shares one
 * address, so this has to fit every pupil opening the same page in the same
 * minute, with room for reloads.
 */
export const RATE_LIMIT_SHARED_READ: RateLimitConfig = {
  limit: 2000,
  windowSeconds: 60,
}

/**
 * Lessons opened or quizzes handed in from one address while the sign-in
 * service is too slow to say who is asking: 300 per minute on each. Several
 * classes at once, with a retry each.
 */
export const RATE_LIMIT_UNCHECKED_CLASS: RateLimitConfig = {
  limit: 300,
  windowSeconds: 60,
}

/** Lenient: 60 requests per minute (read-only endpoints) */
export const RATE_LIMIT_LENIENT: RateLimitConfig = {
  limit: 60,
  windowSeconds: 60,
}