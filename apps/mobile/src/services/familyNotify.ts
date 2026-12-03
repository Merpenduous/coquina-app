// The Firebase side of FamilyNotifyDevices (Flutter services/notify/firebase_family_notify.dart): the push token from
// React Native Firebase Messaging and the users/{uid}/devices/{id} documents on Firestore. The notification permission
// is asked through the CoquinaNotify module (RNFirebase's requestPermission does nothing on Android, where Flutter's
// firebase_messaging showed the Android 13 prompt).
import { getApp } from '@react-native-firebase/app';
import { deleteDoc, doc, getFirestore, serverTimestamp, setDoc, Timestamp } from '@react-native-firebase/firestore';
import { getMessaging, getToken, onMessage, onTokenRefresh } from '@react-native-firebase/messaging';
import type { DeviceDocs, PushTokens } from '@coquina/core';
import { notificationPermission } from './notifications';

export function firebasePushTokens(): PushTokens {
  const m = getMessaging(getApp());
  return {
    askPermission: () => notificationPermission.request(),
    token: async () => (await getToken(m)) || null,
    onTokenRefresh: (listener) => onTokenRefresh(m, listener),
    onForeground: (listener) =>
      onMessage(m, (msg) => {
        const kind = typeof msg.data?.['kind'] === 'string' ? (msg.data['kind'] as string) : undefined;
        if (msg.notification != null) listener(msg.notification.title ?? '', msg.notification.body ?? '', kind);
      }),
  };
}

export function firestoreDeviceDocs(): DeviceDocs {
  const db = getFirestore();
  const ref = (uid: string, id: string) => doc(db, 'users', uid, 'devices', id);
  return {
    put: (uid, id, data) => setDoc(ref(uid, id), { ...data, updatedAt: serverTimestamp() }),
    remove: (uid, id) => deleteDoc(ref(uid, id)),
    // Shopping mode (2026-12-03): merged into the device's document; functions/familyNotify.js reads it.
    shopping: (uid, id, until) =>
      setDoc(ref(uid, id), { shoppingUntil: until === null ? null : Timestamp.fromMillis(until), updatedAt: serverTimestamp() }, { merge: true }),
  };
}
