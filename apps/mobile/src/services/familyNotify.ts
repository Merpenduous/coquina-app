// The Firebase side of FamilyNotifyDevices (Flutter services/notify/firebase_family_notify.dart): the push token from
// React Native Firebase Messaging and the users/{uid}/devices/{id} documents on Firestore. The notification permission
// is asked through the CoquinaNotify module (RNFirebase's requestPermission does nothing on Android, where Flutter's
// firebase_messaging showed the Android 13 prompt).
import { getApp } from '@react-native-firebase/app';
import { deleteDoc, doc, getFirestore, serverTimestamp, setDoc } from '@react-native-firebase/firestore';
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
        if (msg.notification != null) listener(msg.notification.title ?? '', msg.notification.body ?? '');
      }),
  };
}

export function firestoreDeviceDocs(): DeviceDocs {
  const db = getFirestore();
  const ref = (uid: string, id: string) => doc(db, 'users', uid, 'devices', id);
  return {
    put: (uid, id, data) => setDoc(ref(uid, id), { ...data, updatedAt: serverTimestamp() }),
    remove: (uid, id) => deleteDoc(ref(uid, id)),
  };
}
