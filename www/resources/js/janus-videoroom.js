await import('https://cdn.jsdelivr.net/npm/webrtc-adapter@8.2.3/out/adapter.min.js');
await import('https://cdn.jsdelivr.net/gh/meetecho/janus-gateway@v1.4.7/html/demos/janus.min.js');

/**
 * JanusVideoRoom
 * --------------
 * Simple wrapper around the `janus.plugin.videoroom` plugin (multistream).
 *
 * Derived from Meetecho's "mvideoroom.js" demo
 * (https://janus.conf.meetecho.com/demos/mvideoroom.js) with AI
 * support.
 *
 * ---------------------------------------------------------------------------
 * EVENTS  (room.on('name', payload => ...); on() returns a function that removes the listener)
 * ---------------------------------------------------------------------------
 *  joined                 { id, privateId, room }             you are in the room
 *  feed-added             { id, display, streams }            a participant appeared
 *  feed-removed           { id, display }                     a participant left / stopped publishing
 *  remote-stream-added    { feedId, display, mid, kind, stream, track, info }
 *                         a new remote stream is ready (one event per
 *                         track: typically one audio and one video per feed)
 *  remote-stream-removed  { feedId, display, mid, kind, reason }   remote stream removed
 *  remote-stream-muted    { feedId, display, mid, kind, muted }    remote track stopped / resumed flowing
 *  remote-quality         { mid, feedId, substream, temporal, spatialLayer, temporalLayer }
 *  local-stream-added     { kind, track, stream }             our local capture has started
 *  local-stream-removed   { kind, track }
 *  published              {}                                  our stream is now reaching Janus
 *  unpublished            {}                                  we stopped publishing
 *  media-rejected         { audio, video }                    Janus rejected one of our media (codec)
 *  ice-state              { role: 'publisher'|'subscriber', state }
 *  slow-link              { role, uplink, lost, mid }
 *  room-destroyed         { room }
 *  error                  { context, error }                  non-fatal errors (the Promises do not report them)
 *  disconnected           { reason, error? }                  session closed, everything cleaned up
 *
 * After `disconnected` the instance is clean and connect() can be called again.
 */

const LOG_LEVELS = { debug: 0, info: 1, warn: 2, error: 3, silent: 4 };

class JanusVideoRoom {
  // ---- options and general state -------------------------------------------
  #opts;
  #handlers = new Map();          // event name -> Set of callbacks
  #state = 'idle';                // idle | connecting | connected | closed
  #janus = null;                  // Janus session
  #publisher = null;              // plugin handle: join + publish
  #subscriber = null;             // plugin handle: receives ALL the remote streams
  #myId = null;
  #privateId = null;
  #publishing = false;
  #pageHideHandler = null;
  #resubscribeAttempts = 0;

  // ---- pending async answers from the plugin ----------------------------
  #pendingJoin = null;            // join as publisher
  #pendingSubscriberJoin = null;  // join as subscriber
  #queue = Promise.resolve();     // serializes the (un)subscribe operations

  // ---- room data --------------------------------------------------
  #feeds = new Map();             // feedId -> { id, display, streams[] }
  #subscriptions = new Map();     // feedId -> Set(publisher mids) we are subscribed to
  #subStreams = new Map();        // mid (subscriber side) -> stream info (feed_id, ...)
  #remoteTracks = new Map();      // mid (subscriber side) -> { feedId, display, kind, track, stream }
  #localTracks = new Map();       // track.id -> { kind, track, stream }

  /**
   * @param {object} options
   * @param {string|string[]} options.server  Janus URL (ws://, wss://, http(s)://)
   * @param {number|string}   options.room    room ID
   * @param {string}  [options.display]       name shown to the others
   * @param {Array}   [options.iceServers]    STUN/TURN
   * @param {string}  [options.token]         Janus authentication token
   * @param {string}  [options.apisecret]     Janus API secret
   * @param {string}  [options.opaqueId]      opaque ID for Janus logs
   * @param {string}  [options.acodec]        force the audio codec (e.g. 'opus')
   * @param {string}  [options.vcodec]        force the video codec (e.g. 'vp8', 'vp9', 'h264', 'av1')
   * @param {boolean} [options.simulcast]     publish video using simulcast
   * @param {string}  [options.svc]           SVC mode (vp9/av1 only), e.g. 'L3T3'
   * @param {boolean} [options.useMsid]       use msid in the subscriber SDP
   * @param {boolean} [options.destroyOnPageHide=true] closes the session when the page is closed
   * @param {string}  [options.logLevel='debug']  'debug'|'info'|'warn'|'error'|'silent'
   * @param {string}  [options.logPrefix]
   * @param {boolean|string[]} [options.janusDebug] janus.js internal logs (default: warn/error only)
   */
  constructor(options = {}) {
    if (typeof Janus === 'undefined') throw new Error('JanusVideoRoom: janus.js is not loaded');
    if (!options.server) throw new Error('JanusVideoRoom: "server" is required');
    if (options.room === undefined || options.room === null) throw new Error('JanusVideoRoom: "room" is required');

    this.#opts = {
      display: 'anonymous',
      iceServers: undefined,
      token: undefined,
      apisecret: undefined,
      opaqueId: 'videoroom-' + Janus.randomString(12),
      acodec: null,
      vcodec: null,
      simulcast: false,
      svc: null,
      useMsid: false,
      destroyOnPageHide: true,
      logLevel: 'debug',   // with console.debug the browser hides them unless "Verbose" is enabled
      logPrefix: '[VideoRoom]',
      janusDebug: ['warn', 'error'],
      ...options,
    };
  }

  // ==========================================================================
  //  Public API
  // ==========================================================================

  /** 'idle' | 'connecting' | 'connected' | 'closed' */
  get state() { return this.#state; }
  get myId() { return this.#myId; }
  get isPublishing() { return this.#publishing; }

  /** Participants currently in the room (not including us). */
  get feeds() {
    return [...this.#feeds.values()].map((f) => ({ ...f, streams: [...f.streams] }));
  }

  /** Remote streams currently active. */
  get remoteStreams() {
    return [...this.#remoteTracks.entries()].map(([mid, t]) => ({ mid, ...t }));
  }

  /** Add a listener. Returns a function that removes it. */
  on(event, handler) {
    if (!this.#handlers.has(event)) this.#handlers.set(event, new Set());
    this.#handlers.get(event).add(handler);
    return () => this.off(event, handler);
  }

  off(event, handler) {
    this.#handlers.get(event)?.delete(handler);
  }

  /**
   * Create the session, attach to the plugin and join the room.
   * The Promise resolves on `joined`. On error it cleans everything up and rejects.
   */
  async connect() {
    if (this.#state === 'connecting' || this.#state === 'connected') {
      throw new Error(`connect(): already ${this.#state}`);
    }
    this.#state = 'connecting';
    this.#info(`connecting to ${this.#opts.server}, room ${this.#opts.room}`);

    try {
      await this.#initJanus();
      await this.#createSession();
      this.#assertAlive();

      this.#publisher = await this.#attach(this.#publisherCallbacks());
      this.#assertAlive();
      this.#info(`publisher handle attached (id=${this.#publisher.getId()})`);

      await this.#joinRoom();
    } catch (err) {
      this.#error('connect failed:', err.message || err);
      this.#teardown('connect-failed', { error: err });
      throw err;
    }
  }

  /** Leave the room and release everything (peer connections, local tracks, timers). */
  disconnect() {
    this.#teardown('disconnect-called');
  }

  /**
   * Publish audio and/or video. `audio`/`video` can be `true` or
   * (if your janus.js version supports it) a constraints object or a
   * MediaStreamTrack: they are passed to janus.js as `capture`.
   */
  async publish({ audio = true, video = true } = {}) {
    this.#assertConnected('publish');
    if (!audio && !video) throw new Error('publish(): enable at least audio or video');
    if (this.#publishing) throw new Error('publish(): already publishing, call unpublish() first');

    const { acodec, vcodec, simulcast, svc } = this.#opts;
    const tracks = [];
    if (audio) tracks.push({ type: 'audio', capture: audio, recv: false });
    if (video) {
      tracks.push({
        type: 'video', capture: video, recv: false,
        simulcast,
        // SVC is only supported with VP9 and AV1
        svc: (vcodec === 'vp9' || vcodec === 'av1') && svc ? svc : null,
      });
    }

    this.#info(`publishing (audio=${Boolean(audio)}, video=${Boolean(video)})`);
    this.#publishing = true;
    try {
      const jsep = await this.#createOffer(tracks);
      this.#assertConnected('publish');
      this.#debug('got publisher SDP offer');

      const configure = { request: 'configure', audio: Boolean(audio), video: Boolean(video) };
      if (acodec) configure.audiocodec = acodec;
      if (vcodec) configure.videocodec = vcodec;
      await this.#send(this.#publisher, configure, jsep);
    } catch (err) {
      this.#publishing = false;
      this.#error('publish failed:', err.message || err);
      try { this.#publisher?.hangup(); } catch { /* nothing to do */ }
      throw err;
    }
  }

  /** Stop publishing (we stay in the room and keep receiving). */
  async unpublish() {
    if (!this.#publishing || !this.#publisher) return;
    this.#info('unpublishing');
    try {
      await this.#send(this.#publisher, { request: 'unpublish' });
      // the rest happens in #onPublisherEvent ('unpublished: ok') -> hangup -> cleanup
    } catch (err) {
      this.#warn('unpublish request failed, hanging up anyway:', err.message || err);
      try { this.#publisher.hangup(); } catch { /* nothing to do */ }
    }
  }

  setAudioMuted(muted) {
    if (!this.#publisher) return;
    if (muted) this.#publisher.muteAudio(); else this.#publisher.unmuteAudio();
  }

  setVideoMuted(muted) {
    if (!this.#publisher) return;
    if (muted) this.#publisher.muteVideo(); else this.#publisher.unmuteVideo();
  }

  get isAudioMuted() { return Boolean(this.#publisher?.isAudioMuted()); }
  get isVideoMuted() { return Boolean(this.#publisher?.isVideoMuted()); }

  /** Current bitrate (a string like "512 kbits/sec") of a remote stream. */
  getRemoteBitrate(mid) {
    return this.#subscriber?.getBitrate(mid) ?? null;
  }

  /**
   * Send a "configure" for a remote stream, useful for simulcast/SVC.
   * E.g.: room.configureRemote(mid, { substream: 0 })  or  { spatial_layer: 1, temporal_layer: 2 }
   */
  configureRemote(mid, params) {
    this.#assertConnected('configureRemote');
    if (!this.#subscriber) throw new Error('configureRemote(): no active subscription');
    return this.#send(this.#subscriber, { request: 'configure', mid, ...params });
  }

  // ==========================================================================
  //  Session and handles
  // ==========================================================================

  #initJanus() {
    return new Promise((resolve, reject) => {
      Janus.init({
        debug: this.#opts.janusDebug,
        callback: () => {
          if (!Janus.isWebrtcSupported()) reject(new Error('WebRTC is not supported by this browser'));
          else resolve();
        },
      });
    });
  }

  #createSession() {
    return new Promise((resolve, reject) => {
      let created = false;
      this.#janus = new Janus({
        server: this.#opts.server,
        iceServers: this.#opts.iceServers,
        token: this.#opts.token,
        apisecret: this.#opts.apisecret,
        success: () => {
          created = true;
          this.#info('Janus session created');
          this.#installPageHideHandler();
          resolve();
        },
        error: (err) => {
          const error = err instanceof Error ? err : new Error(String(err));
          if (!created) reject(error);                         // creation failed
          else this.#teardown('session-error', { error });     // lost the connection to the server
        },
        destroyed: () => this.#teardown('session-destroyed'),
      });
    });
  }

  #attach(callbacks) {
    return new Promise((resolve, reject) => {
      this.#janus.attach({
        plugin: 'janus.plugin.videoroom',
        opaqueId: this.#opts.opaqueId,
        ...callbacks,
        success: resolve,
        error: (err) => reject(err instanceof Error ? err : new Error(`attach failed: ${err}`)),
      });
    });
  }

  #joinRoom() {
    const pending = this.#deferred('join room');
    this.#pendingJoin = pending;
    this.#send(this.#publisher, {
      request: 'join',
      room: this.#opts.room,
      ptype: 'publisher',
      display: this.#opts.display,
    }).catch(pending.reject);
    return pending.promise;
  }

  #installPageHideHandler() {
    if (!this.#opts.destroyOnPageHide || typeof window === 'undefined' || this.#pageHideHandler) return;
    this.#pageHideHandler = () => this.#teardown('page-hide', { unload: true });
    window.addEventListener('pagehide', this.#pageHideHandler);
  }

  // ==========================================================================
  //  Publisher: plugin callbacks
  // ==========================================================================

  #publisherCallbacks() {
    return {
      iceState: (state) => this.#onIceState('publisher', state),
      mediaState: (medium, on, mid) =>
        this.#debug(`Janus ${on ? 'started' : 'stopped'} receiving our ${medium} (mid=${mid})`),
      webrtcState: (on) => {
        this.#info(`publisher PeerConnection is ${on ? 'up' : 'down'}`);
        if (on && this.#publishing) this.#emit('published', {});
      },
      slowLink: (uplink, lost, mid) => this.#onSlowLink('publisher', uplink, lost, mid),
      onmessage: (msg, jsep) => this.#onPublisherMessage(msg, jsep),
      onlocaltrack: (track, on) => this.#onLocalTrack(track, on),
      oncleanup: () => this.#onPublisherCleanup(),
      ondetached: () => this.#debug('publisher handle detached'),
      // onremotetrack: the publisher handle is send-only, nothing expected here
    };
  }

  #onPublisherMessage(msg, jsep) {
    if (this.#state === 'closed') return;
    this.#debug('publisher message:', msg);

    if (msg.error) {
      const err = this.#pluginError(msg);
      if (this.#pendingJoin) {
        this.#pendingJoin.reject(err);
        this.#pendingJoin = null;
      } else {
        this.#reportError('publisher', err);
      }
    } else if (msg.videoroom === 'joined') {
      this.#onJoined(msg);
    } else if (msg.videoroom === 'destroyed') {
      this.#warn(`room ${msg.room} has been destroyed`);
      this.#emit('room-destroyed', { room: msg.room });
      this.#teardown('room-destroyed');
      return;
    } else if (msg.videoroom === 'event') {
      this.#onPublisherEvent(msg);
    }

    if (jsep) this.#onPublisherJsep(msg, jsep);
  }

  #onJoined(msg) {
    this.#myId = msg.id;
    this.#privateId = msg.private_id;
    this.#state = 'connected';
    this.#info(`joined room ${msg.room} with id ${this.#myId}`);
    this.#emit('joined', { id: this.#myId, privateId: this.#privateId, room: msg.room });

    this.#addFeeds(msg.publishers);

    this.#pendingJoin?.resolve();
    this.#pendingJoin = null;
  }

  #onPublisherEvent(msg) {
    if (msg.streams) {
      // Information about our own streams (answer to our "configure")
      this.#debug('our own streams:', msg.streams);
    } else if (msg.publishers) {
      this.#addFeeds(msg.publishers);
    } else if (msg.leaving) {
      if (msg.leaving !== 'ok') this.#removeFeed(msg.leaving, 'leaving');
    } else if (msg.unpublished) {
      if (msg.unpublished === 'ok') {
        // That's us: close the publishing PeerConnection (-> oncleanup)
        this.#publisher?.hangup();
      } else {
        this.#removeFeed(msg.unpublished, 'unpublished');
      }
    }
  }

  #onPublisherJsep(msg, jsep) {
    this.#debug('handling remote SDP (publisher)');
    this.#publisher.handleRemoteJsep({ jsep });

    // Janus may reject audio/video (e.g. a codec not allowed in the room)
    const hasLocal = (kind) => [...this.#localTracks.values()].some((t) => t.kind === kind);
    const audio = hasLocal('audio') && !msg.audio_codec;
    const video = hasLocal('video') && !msg.video_codec;
    if (audio || video) {
      this.#warn(`media rejected by Janus (audio=${audio}, video=${video})`);
      this.#emit('media-rejected', { audio, video });
    }
  }

  #onLocalTrack(track, on) {
    if (this.#state === 'closed') return;
    if (on) {
      if (this.#localTracks.has(track.id)) return;
      const stream = new MediaStream([track]);
      this.#localTracks.set(track.id, { kind: track.kind, track, stream });
      this.#info(`local ${track.kind} track added`);
      this.#emit('local-stream-added', { kind: track.kind, track, stream });
    } else {
      this.#removeLocalTrack(track.id);
    }
  }

  #removeLocalTrack(trackId) {
    const entry = this.#localTracks.get(trackId);
    if (!entry) return;
    this.#localTracks.delete(trackId);
    try { entry.track.stop(); } catch { /* already stopped */ }   // turns off camera/microphone
    this.#info(`local ${entry.kind} track removed`);
    this.#emit('local-stream-removed', { kind: entry.kind, track: entry.track });
  }

  #onPublisherCleanup() {
    this.#debug('publisher cleanup');
    const wasPublishing = this.#publishing;
    this.#publishing = false;
    for (const id of [...this.#localTracks.keys()]) this.#removeLocalTrack(id);
    if (wasPublishing && this.#state !== 'closed') {
      this.#info('we are unpublished now');
      this.#emit('unpublished', {});
    }
  }

  #createOffer(tracks) {
    return new Promise((resolve, reject) => {
      this.#publisher.createOffer({
        tracks,
        success: resolve,
        error: (err) => reject(err instanceof Error ? err : new Error(String(err))),
      });
    });
  }

  // ==========================================================================
  //  Feeds (participants) and subscriber
  // ==========================================================================

  #addFeeds(list = []) {
    const updated = [];
    for (const p of list) {
      if (p.dummy) continue;
      const isNew = !this.#feeds.has(p.id);
      const feed = { id: p.id, display: p.display, streams: p.streams ?? [] };
      this.#feeds.set(p.id, feed);
      if (isNew) {
        this.#info(`feed added: ${p.id} (${p.display}), ${feed.streams.length} streams`);
        this.#emit('feed-added', { id: p.id, display: p.display, streams: feed.streams });
      } else {
        this.#debug(`feed ${p.id} updated its streams`);
      }
      updated.push(feed);
    }
    if (updated.length) this.#enqueue(() => this.#subscribeTo(updated));
  }

  #removeFeed(id, reason) {
    const feed = this.#feeds.get(id);
    if (!feed) return;
    this.#info(`feed removed: ${id} (${feed.display}), reason: ${reason}`);
    this.#feeds.delete(id);

    // First its streams (so listeners can detach them from the DOM), then the feed itself
    for (const [mid, t] of [...this.#remoteTracks]) {
      if (t.feedId === id) this.#removeRemoteTrack(mid, 'feed-left');
    }
    this.#emit('feed-removed', { id, display: feed.display });

    if (this.#subscriptions.delete(id) && this.#subscriber) {
      this.#enqueue(() => this.#send(this.#subscriber, { request: 'unsubscribe', streams: [{ feed: id }] }));
    }
  }

  /** Run the (un)subscribe operations one at a time, without ever getting stuck. */
  #enqueue(task) {
    this.#queue = this.#queue
      .then(() => (this.#state === 'connected' ? task() : undefined))
      .catch((err) => this.#reportError('subscription', err));
  }

  async #subscribeTo(feeds) {
    const add = [];
    const remove = [];

    for (const feed of feeds) {
      if (!this.#feeds.has(feed.id)) continue;   // it has left in the meantime
      for (const s of feed.streams) {
        const subs = this.#subscriptions.get(feed.id) ?? new Set();

        if (s.disabled) {
          if (subs.delete(s.mid)) remove.push({ feed: feed.id, mid: s.mid });
          continue;
        }
        if (this.#isUnsupportedCodec(s)) {
          this.#warn(`feed ${feed.id}: ${s.codec} video not supported by this Safari, skipping mid ${s.mid}`);
          continue;
        }
        if (subs.has(s.mid)) continue;           // already subscribed

        subs.add(s.mid);
        this.#subscriptions.set(feed.id, subs);
        add.push({ feed: feed.id, mid: s.mid });
      }
    }

    if (!add.length && !remove.length) return;
    this.#debug('subscription changes:', { add, remove });

    if (this.#subscriber) {
      // The handle is already there: just update the existing subscription
      const update = { request: 'update' };
      if (add.length) update.subscribe = add;
      if (remove.length) update.unsubscribe = remove;
      await this.#send(this.#subscriber, update);
    } else if (add.length) {
      await this.#createSubscriber(add);
    }
  }

  async #createSubscriber(streams) {
    let handle = null;
    const isCurrent = () => handle !== null && handle === this.#subscriber;

    try {
      handle = await this.#attach({
        iceState: (s) => isCurrent() && this.#onIceState('subscriber', s),
        webrtcState: (on) => isCurrent() && this.#info(`subscriber PeerConnection is ${on ? 'up' : 'down'}`),
        slowLink: (up, lost, mid) => isCurrent() && this.#onSlowLink('subscriber', up, lost, mid),
        onmessage: (msg, jsep) => isCurrent() && this.#onSubscriberMessage(msg, jsep),
        onremotetrack: (track, mid, on, meta) => isCurrent() && this.#onRemoteTrack(track, mid, on, meta),
        oncleanup: () => isCurrent() && this.#onSubscriberCleanup(),
        ondetached: () => this.#debug('subscriber handle detached'),
        // onlocaltrack: the subscriber handle is receive-only, nothing expected here
      });
      if (this.#state !== 'connected') {          // closed in the meantime
        try { handle.detach(); } catch { /* nothing to do */ }
        return;
      }
      this.#subscriber = handle;
      this.#info(`subscriber handle attached (id=${handle.getId()})`);

      const pending = this.#deferred('subscriber join');
      this.#pendingSubscriberJoin = pending;
      this.#send(handle, {
        request: 'join',
        room: this.#opts.room,
        ptype: 'subscriber',
        streams,
        use_msid: this.#opts.useMsid,
        private_id: this.#privateId,
      }).catch(pending.reject);
      await pending.promise;
    } catch (err) {
      if (handle && !this.#subscriber) {
        try { handle.detach(); } catch { /* nothing to do */ }
      }
      this.#resetSubscriber('subscriber-failed');
      throw err;
    }
  }

  #onSubscriberMessage(msg, jsep) {
    if (this.#state === 'closed') return;
    this.#debug('subscriber message:', msg);

    if (msg.error) {
      const err = this.#pluginError(msg);
      if (this.#pendingSubscriberJoin) {
        this.#pendingSubscriberJoin.reject(err);
        this.#pendingSubscriberJoin = null;
      } else {
        this.#reportError('subscriber', err);
      }
    } else if (msg.videoroom === 'attached') {
      // From now on, new requests just update this subscription
      this.#info(`subscriber attached to room ${msg.room}`);
      this.#pendingSubscriberJoin?.resolve();
      this.#pendingSubscriberJoin = null;
    } else if (msg.videoroom === 'event') {
      this.#onSubscriberLayerEvent(msg);
    }

    // Map mid -> stream info (it tells us which feed a track belongs to)
    if (msg.streams) {
      for (const s of msg.streams) this.#subStreams.set(s.mid, s);
    }

    if (jsep) this.#answerSubscriber(jsep);
  }

  #onSubscriberLayerEvent(msg) {
    const has = (v) => v !== undefined && v !== null;
    if (has(msg.substream) || has(msg.temporal) || has(msg.spatial_layer) || has(msg.temporal_layer)) {
      this.#emit('remote-quality', {
        mid: msg.mid,
        feedId: this.#subStreams.get(msg.mid)?.feed_id ?? null,
        substream: msg.substream,
        temporal: msg.temporal,
        spatialLayer: msg.spatial_layer,
        temporalLayer: msg.temporal_layer,
      });
    }
  }

  #answerSubscriber(jsep) {
    const handle = this.#subscriber;
    this.#debug('handling remote SDP (subscriber)');
    handle.createAnswer({
      jsep,
      // We only mention the data channel: audio and video offered by Janus are accepted
      // automatically as receive-only, since we capture nothing here.
      tracks: [{ type: 'data' }],
      success: (answer) => {
        if (handle !== this.#subscriber) return;   // reset in the meantime
        this.#send(handle, { request: 'start', room: this.#opts.room }, answer)
          .catch((err) => this.#reportError('subscriber start', err));
      },
      error: (err) => this.#reportError('subscriber createAnswer', err),
    });
  }

  #onRemoteTrack(track, mid, on, metadata) {
    if (this.#state === 'closed') return;
    const reason = metadata?.reason;
    this.#debug(`remote track mid=${mid} ${on ? 'on' : 'off'}${reason ? ` (${reason})` : ''}`);

    const existing = this.#remoteTracks.get(mid);

    // mute/unmute: the track still exists, so it is not a removed stream
    if (reason === 'mute' || reason === 'unmute') {
      if (existing) this.#emit('remote-stream-muted', { ...this.#publicTrack(mid, existing), muted: reason === 'mute' });
      return;
    }

    if (!on) {
      this.#removeRemoteTrack(mid, reason ?? 'removed');
      return;
    }
    if (existing) return;   // duplicate notification

    const info = this.#subStreams.get(mid) ?? null;
    const feedId = info?.feed_id ?? null;
    const entry = {
      feedId,
      display: this.#feeds.get(feedId)?.display ?? info?.feed_display ?? null,
      kind: track.kind,
      track,
      stream: new MediaStream([track]),
      info,
    };
    this.#remoteTracks.set(mid, entry);
    this.#resubscribeAttempts = 0;
    this.#info(`remote ${entry.kind} stream added: feed ${feedId} (${entry.display}), mid ${mid}`);
    this.#emit('remote-stream-added', this.#publicTrack(mid, entry));
  }

  #removeRemoteTrack(mid, reason) {
    const entry = this.#remoteTracks.get(mid);
    if (!entry) return;                   // already removed: the event is fired only once
    this.#remoteTracks.delete(mid);
    this.#subStreams.delete(mid);
    this.#info(`remote ${entry.kind} stream removed: feed ${entry.feedId}, mid ${mid} (${reason})`);
    this.#emit('remote-stream-removed', {
      feedId: entry.feedId, display: entry.display, mid, kind: entry.kind, reason,
    });
  }

  #publicTrack(mid, e) {
    return { feedId: e.feedId, display: e.display, mid, kind: e.kind, stream: e.stream, track: e.track, info: e.info };
  }

  /** The subscriber PeerConnection is gone (ICE failed, hangup from the server, ...). */
  #onSubscriberCleanup() {
    this.#warn('subscriber PeerConnection closed');
    this.#resetSubscriber('subscriber-cleanup');

    // A few attempts to subscribe again to the remaining feeds, then we give up
    if (this.#state === 'connected' && this.#feeds.size > 0 && this.#resubscribeAttempts < 3) {
      this.#resubscribeAttempts++;
      this.#info(`re-subscribing to ${this.#feeds.size} feeds (attempt ${this.#resubscribeAttempts}/3)`);
      setTimeout(() => {
        this.#enqueue(() => this.#subscribeTo([...this.#feeds.values()]));
      }, 1000);
    }
  }

  /** Forget the current subscriber and report the removal of all its streams. */
  #resetSubscriber(reason) {
    const handle = this.#subscriber;
    this.#subscriber = null;        // from now on its callbacks are ignored

    for (const mid of [...this.#remoteTracks.keys()]) this.#removeRemoteTrack(mid, reason);
    this.#subStreams.clear();
    this.#subscriptions.clear();

    this.#pendingSubscriberJoin?.reject(new Error(`subscriber reset (${reason})`));
    this.#pendingSubscriberJoin = null;

    if (handle) {
      try { handle.detach(); } catch { /* nothing to do */ }
    }
  }

  // ==========================================================================
  //  Shutdown and cleanup
  // ==========================================================================

  /** Idempotent: it can be called many times, from different places. */
  #teardown(reason, { error, unload = false } = {}) {
    if (this.#state === 'closed') return;
    const wasConnected = this.#state === 'connected';
    this.#state = 'closed';
    this.#info(`closing (${reason})`);

    if (this.#pageHideHandler) {
      window.removeEventListener('pagehide', this.#pageHideHandler);
      this.#pageHideHandler = null;
    }

    const closedError = error ?? new Error(`closed: ${reason}`);
    this.#pendingJoin?.reject(closedError);
    this.#pendingJoin = null;

    // Remote streams, then feeds, then local tracks: each one fires its own event
    this.#resetSubscriber(reason);
    for (const feed of [...this.#feeds.values()]) {
      this.#emit('feed-removed', { id: feed.id, display: feed.display });
    }
    this.#feeds.clear();

    const wasPublishing = this.#publishing;
    this.#publishing = false;
    for (const id of [...this.#localTracks.keys()]) this.#removeLocalTrack(id);
    if (wasPublishing) this.#emit('unpublished', {});

    // Destroy the session (this also closes every PeerConnection)
    const janus = this.#janus;
    this.#janus = null;
    this.#publisher = null;
    if (janus) {
      try {
        janus.destroy({ unload, cleanupHandles: true, notifyDestroyed: false });
      } catch (err) {
        this.#warn('janus.destroy failed:', err.message || err);
      }
    }

    this.#myId = null;
    this.#privateId = null;
    this.#resubscribeAttempts = 0;
    this.#queue = Promise.resolve();

    this.#emit('disconnected', { reason, error: wasConnected || error ? error : undefined });
  }

  // ==========================================================================
  //  Internal helpers
  // ==========================================================================

  #assertAlive() {
    if (this.#state === 'closed') throw new Error('connection closed');
  }

  #assertConnected(what) {
    if (this.#state !== 'connected') throw new Error(`${what}(): not connected (state: ${this.#state})`);
  }

  /** Promise-based `send` for a plugin handle. */
  #send(handle, message, jsep) {
    this.#debug('send:', message);
    return new Promise((resolve, reject) => {
      handle.send({
        message,
        jsep,
        success: resolve,
        error: (err) => reject(err instanceof Error ? err : new Error(String(err))),
      });
    });
  }

  /** Promise that can be settled from outside, with a timeout (for answers that arrive via onmessage). */
  #deferred(what, ms = 10000) {
    const d = {};
    d.promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${what}: timeout`)), ms);
      d.resolve = (v) => { clearTimeout(timer); resolve(v); };
      d.reject = (e) => { clearTimeout(timer); reject(e); };
    });
    return d;
  }

  #pluginError(msg) {
    return Object.assign(new Error(msg.error), { code: msg.error_code });
  }

  #isUnsupportedCodec(stream) {
    const browser = Janus.webRTCAdapter?.browserDetails?.browser;
    return stream.type === 'video' && browser === 'safari' &&
      ((stream.codec === 'vp9' && !Janus.safariVp9) || (stream.codec === 'vp8' && !Janus.safariVp8));
  }

  #onIceState(role, state) {
    this.#log(state === 'failed' || state === 'disconnected' ? 'warn' : 'debug', `ICE state (${role}): ${state}`);
    this.#emit('ice-state', { role, state });
  }

  #onSlowLink(role, uplink, lost, mid) {
    this.#warn(`slow link (${role}): ${lost} packets lost on mid ${mid} (${uplink ? 'sending' : 'receiving'})`);
    this.#emit('slow-link', { role, uplink, lost, mid });
  }

  /** Non-fatal error: log + `error` event. */
  #reportError(context, err) {
    const error = err instanceof Error ? err : new Error(typeof err === 'string' ? err : JSON.stringify(err));
    this.#error(`${context}:`, error.message);
    this.#emit('error', { context, error });
  }

  #emit(event, payload) {
    for (const handler of [...(this.#handlers.get(event) ?? [])]) {
      try {
        handler(payload);
      } catch (err) {
        // a faulty listener must not break our own logic
        this.#error(`listener for "${event}" threw:`, err);
      }
    }
  }

  // ---- logging: debug = details (hidden by default by the browser), info = lifecycle
  #log(level, ...args) {
    if (LOG_LEVELS[level] < (LOG_LEVELS[this.#opts.logLevel] ?? LOG_LEVELS.debug)) return;
    console[level](this.#opts.logPrefix, ...args);
  }
  #debug(...a) { this.#log('debug', ...a); }
  #info(...a) { this.#log('info', ...a); }
  #warn(...a) { this.#log('warn', ...a); }
  #error(...a) { this.#log('error', ...a); }
}

if (typeof window !== 'undefined') window.JanusVideoRoom = JanusVideoRoom;
