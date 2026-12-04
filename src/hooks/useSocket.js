import { useEffect, useRef } from 'react';
import { io } from 'socket.io-client';
import { API_BASE_URL } from '../constants/apiEndpoints';
import cookie from '../utils/cookies';

/**
 * Shared Socket.IO singleton.
 *
 * Previously every hook that called useSocket() opened its OWN connection
 * (feed, comments, writer, interests, profile… = 4–6 parallel WebSockets
 * per page). Now all callers share ONE multiplexed connection — fewer
 * handshakes, less memory, lower server load. Cleanup is ref-counted:
 * the socket disconnects only when the last consumer unmounts.
 *
 * AUTHENTICATION (fixed): the server derives the user from the JWT presented
 * in the handshake (`socket.handshake.auth.token` / `Authorization: Bearer`).
 * This connection used to be opened with NO credentials, so every socket was
 * a guest and identity-bound events such as `setInterests` answered
 * "Authentication required" even for a logged-in user.
 *
 * The token is read at connect time (and on reconnect), never cached, so a
 * freshly issued JWT is used after login without rebuilding the socket.
 *
 * bfcache handling preserved (pagehide/pageshow/visibilitychange).
 */
let sharedSocket = null;
let refCount = 0;

const currentToken = () => {
  try {
    return cookie('get') || null;
  } catch {
    return null;
  }
};

const getSocket = () => {
  if (sharedSocket) return sharedSocket;
  sharedSocket = io(API_BASE_URL, {
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: 5,
    reconnectionDelay: 1000,
    // socket.io-client calls this before EVERY (re)connect attempt, so the
    // handshake always carries the current session token.
    auth: (cb) => {
      const token = currentToken();
      cb(token ? { token } : {});
    },
  });

  // A session that appears/disappears mid-connection (login/logout in another
  // flow) must re-handshake so the server re-derives the identity.
  let lastToken = currentToken();
  const syncToken = () => {
    const token = currentToken();
    if (token === lastToken) return;
    lastToken = token;
    if (sharedSocket) {
      sharedSocket.auth = { ...(token ? { token } : {}) };
      sharedSocket.disconnect().connect();
    }
  };

  // Gracefully handle browser Back-Forward Cache (bfcache)
  const handlePageHide = () => {
    if (sharedSocket?.connected) sharedSocket.disconnect();
  };
  const handlePageShow = (event) => {
    if (event.persisted && sharedSocket && !sharedSocket.connected) {
      syncToken();
      sharedSocket.connect();
    }
  };
  const handleVisibilityChange = () => {
    if (document.visibilityState === 'visible' && sharedSocket && !sharedSocket.connected) {
      syncToken();
      sharedSocket.connect();
    }
  };
  window.addEventListener('pagehide', handlePageHide);
  window.addEventListener('pageshow', handlePageShow);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  return sharedSocket;
};

/**
 * Custom hook to share the app-wide socket connection.
 * @returns {React.MutableRefObject} - The socket reference.
 */
const useSocket = () => {
  const socketRef = useRef(null);

  useEffect(() => {
    socketRef.current = getSocket();
    refCount += 1;
    return () => {
      refCount -= 1;
      // Last consumer gone → tear down (route-level unmount only).
      if (refCount <= 0 && sharedSocket) {
        sharedSocket.disconnect();
        sharedSocket = null;
        refCount = 0;
      }
    };
  }, []);

  return socketRef;
};

export default useSocket;
