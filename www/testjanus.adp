<html>
  <head>
    <script src="https://cdn.jsdelivr.net/npm/webrtc-adapter@8.2.3/out/adapter.min.js"></script>
    <script src="https://cdn.jsdelivr.net/gh/meetecho/janus-gateway@v1.4.7/html/demos/janus.min.js"></script>
    <script src="/resources/aframe-vr/js/janus-videoroom.js"></script>
  </head>
  <body>
    <video id="local" autoplay playsinline muted></video>
    <div id="remotes"></div>
    <button id="mute">Mute</button> <button id="leave">Leave</button>
    <script>
      function createRoom() {
	  return new JanusVideoRoom({
	      server: 'wss://localhost:8088/janus/ws',
	      room: <% ad_conn package_id %>,
	      display: '<% ad_conn user_id %>',
	      logLevel: 'info'
	  });
      }

      function wireEvents(room) {
	  const remotes = document.getElementById('remotes');

	  room.on('feed-added', (feed) => {
	      const box = document.createElement('div');
	      box.id = 'feed-' + feed.id;
	      const title = document.createElement('h3');
	      title.textContent = feed.display;          // textContent, never innerHTML
	      box.appendChild(title);
	      remotes.appendChild(box);
	  });

	  room.on('feed-removed', (feed) => {
	      const box = document.getElementById('feed-' + feed.id);
	      if (box) box.remove();
	  });

	  room.on('remote-stream-added', (e) => {
	      const el = document.createElement(e.kind === 'audio' ? 'audio' : 'video');
	      el.id = 'remote-' + e.mid;
	      el.autoplay = true;
	      el.playsInline = true;
	      el.srcObject = e.stream;
	      const box = document.getElementById('feed-' + e.feedId);
	      (box || remotes).appendChild(el);
	  });

	  room.on('remote-stream-removed', (e) => {
	      const el = document.getElementById('remote-' + e.mid);
	      if (el) el.remove();
	  });

	  room.on('local-stream-added', (e) => {
	      if (e.kind === 'video') document.getElementById('local').srcObject = e.stream;
	  });
	  room.on('local-stream-removed', (e) => {
	      if (e.kind === 'video') document.getElementById('local').srcObject = null;
	  });

	  room.on('error', (e) => console.error('Room error in', e.context, e.error));
	  room.on('disconnected', (e) => console.warn('Disconnected:', e.reason));
      }

      const room = createRoom();
      wireEvents(room);

      async function start() {
	  try {
	      await room.connect();                               // rejects on failure
	      await room.publish({ audio: true, video: true });   // or { audio: true, video: false }
	  } catch (err) {
	      console.error('Could not start:', err);
	  }
      }
      start();

      document.getElementById('mute').onclick = () => {
	  room.setAudioMuted(!room.isAudioMuted);               // getter: no parentheses
      };
      document.getElementById('leave').onclick = async () => {
	  await room.unpublish();                               // returns a Promise
	  room.disconnect();
      };

      // Reading the state
      console.log(room.state, room.myId, room.isPublishing);
      for (const feed of room.feeds) console.log(feed.id, feed.display);   // array of copies
      for (const s of room.remoteStreams) console.log(s.mid, s.kind);      // array of copies
    </script>
  </body>
</html>
