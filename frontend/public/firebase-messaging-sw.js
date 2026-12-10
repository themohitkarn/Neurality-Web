importScripts("https://www.gstatic.com/firebasejs/9.1.3/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/9.1.3/firebase-messaging-compat.js");
importScripts("/firebase-config.js");

const firebaseConfig = self.__FIREBASE_CONFIG__ || {};
const isConfigured = Boolean(
  firebaseConfig.apiKey &&
    firebaseConfig.projectId &&
    firebaseConfig.messagingSenderId &&
    firebaseConfig.appId
);

if (isConfigured) {
  firebase.initializeApp(firebaseConfig);
  const messaging = firebase.messaging();

  messaging.onBackgroundMessage((payload) => {
    const notificationTitle = payload?.notification?.title || "Neurality";
    const notificationOptions = {
      body: payload?.notification?.body || "",
      icon: payload?.notification?.image || "/icon-192.png",
    };

    self.registration.showNotification(notificationTitle, notificationOptions);
  });
}
