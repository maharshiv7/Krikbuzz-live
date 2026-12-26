import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import Redis from "ioredis";

export const DEFAULT_REDIS_CHANNEL = "krikbuzz:events";

export class RedisBus extends EventEmitter {
  constructor({
    redisUrl = undefined,
    instanceId = crypto.randomUUID(),
    channel = DEFAULT_REDIS_CHANNEL,
    clientFactory = null,
    logger = console,
  } = {}) {
    super();
    this._redisUrl = typeof redisUrl === "string" && redisUrl.trim() ? redisUrl.trim() : null;
    this.instanceId = instanceId;
    this._channel = channel;
    this._clientFactory = clientFactory;
    this._logger = logger;

    this._enabled = Boolean(this._redisUrl || this._clientFactory);
    this._pub = null;
    this._sub = null;
    this._pubReady = false;
    this._subReady = false;
    this._everReady = false;
    this._hadDisconnect = false;
    this._closed = false;
    this._lastErrorLogMs = 0;
  }

  get enabled() {
    return this._enabled;
  }

  isConnected() {
    return Boolean(this._enabled && !this._closed && this._pubReady && this._subReady);
  }

  _logThrottledError(prefix, error) {
    const now = Date.now();
    if (now - this._lastErrorLogMs > 5000) {
      this._lastErrorLogMs = now;
      this._logger?.warn?.(`${prefix}:`, error?.message || error);
    }
  }

  _createClient(role) {
    if (typeof this._clientFactory === "function") {
      return this._clientFactory(role, this._redisUrl);
    }
    return new Redis(this._redisUrl, {
      lazyConnect: true,
      enableReadyCheck: true,
      maxRetriesPerRequest: 2,
      retryStrategy: (times) => Math.min(2000, 100 * Math.pow(2, Math.min(times, 5))),
    });
  }

  async connect() {
    if (!this._enabled || this._closed) {
      return { enabled: false, connected: false };
    }

    this._pub = this._createClient("pub");
    this._sub = this._createClient("sub");

    this._pub.on("error", (err) => {
      if (this._everReady) {
        this._hadDisconnect = true;
      }
      this._pubReady = false;
      this._logThrottledError("[redis:pub] connection error", err);
    });
    this._pub.on("ready", () => {
      this._pubReady = true;
    });
    this._pub.on("close", () => {
      if (this._everReady || this._pubReady) {
        this._hadDisconnect = true;
      }
      this._pubReady = false;
    });

    this._sub.on("error", (err) => {
      if (this._everReady) {
        this._hadDisconnect = true;
      }
      this._subReady = false;
      this._logThrottledError("[redis:sub] connection error", err);
    });
    this._sub.on("close", () => {
      if (this._everReady || this._subReady) {
        this._hadDisconnect = true;
      }
      this._subReady = false;
    });

    this._sub.on("ready", async () => {
      try {
        await this._sub.subscribe(this._channel);
        this._subReady = true;
        const wasReconnect = this._everReady && this._hadDisconnect;
        this._everReady = true;
        this._hadDisconnect = false;
        if (wasReconnect) {
          this.emit("reconnected");
        }
      } catch (err) {
        this._subReady = false;
        this._logThrottledError("[redis:sub] subscribe failed", err);
      }
    });

    this._sub.on("message", (channel, raw) => {
      if (channel !== this._channel || this._closed) {
        return;
      }
      try {
        const msg = JSON.parse(raw);
        if (!msg || typeof msg !== "object" || typeof msg.kind !== "string") {
          return;
        }
        if (msg.originInstanceId === this.instanceId) {
          return;
        }
        this.emit("event", msg);
        this.emit(msg.kind, msg.payload, msg);
      } catch {
        // Ignore malformed pub/sub messages.
      }
    });

    try {
      await Promise.all([
        typeof this._pub.connect === "function" ? this._pub.connect() : Promise.resolve(),
        typeof this._sub.connect === "function" ? this._sub.connect() : Promise.resolve(),
      ]);
      if (this._sub.status === "ready" && !this._subReady) {
        await this._sub.subscribe(this._channel);
        this._subReady = true;
        this._everReady = true;
      }
      if (this._pub.status === "ready") {
        this._pubReady = true;
      }
    } catch (error) {
      // Do not crash on initial Redis failure; fall back to MongoDB syncing and retry in background.
      this._logThrottledError("[redis] initial connect failed (falling back to DB sync)", error);
    }

    return { enabled: true, connected: this.isConnected() };
  }

  async publish(kind, payload) {
    if (!this._enabled || this._closed || !this._pub || !this._pubReady) {
      return false;
    }
    try {
      const serialized = JSON.stringify({
        kind,
        originInstanceId: this.instanceId,
        payload,
        ts: Date.now(),
      });
      await this._pub.publish(this._channel, serialized);
      return true;
    } catch (error) {
      this._pubReady = false;
      this._hadDisconnect = true;
      this._logThrottledError(`[redis:pub] publish failed for ${kind}`, error);
      return false;
    }
  }

  async close() {
    this._closed = true;
    this._pubReady = false;
    this._subReady = false;
    const shutdownClient = async (client) => {
      if (!client) return;
      try {
        if (typeof client.quit === "function") {
          await Promise.race([
            client.quit(),
            new Promise((r) => setTimeout(r, 300)),
          ]);
        }
      } catch {
        // ignore
      }
      try {
        if (typeof client.disconnect === "function") {
          client.disconnect();
        }
      } catch {
        // ignore
      }
    };
    await Promise.all([shutdownClient(this._pub), shutdownClient(this._sub)]);
  }
}
