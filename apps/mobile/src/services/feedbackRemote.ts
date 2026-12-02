// Flutter services/feedback/firestore_feedback_sender.dart + firestore_feedback_status.dart over React Native
// Firebase. The send writes one feedback/{autoId} doc and does NOT wait: Firestore's cache holds it as a pending write
// and sends it when the phone is online, so the sheet says "Thanks, sent" at once. Works signed out (the rules allow
// create with uid/email null). "Your feedback" reads uid == mine (no orderBy, so no index; sorted here) and answers
// null, never an error.
import { collection, doc, getDocs, getFirestore, limit, query, serverTimestamp, setDoc, where } from '@react-native-firebase/firestore';
import {
  deviceInfo,
  FeedbackLimits,
  FeedbackPayloads,
  FeedbackSendResults,
  MyFeedbacks,
  type DeviceInfo,
  type FeedbackPayload,
  type FeedbackSendResult,
  type FeedbackSender,
  type FeedbackStatusReader,
  type MyFeedback,
} from '@coquina/core';
import { Platform } from 'react-native';
import { diagnosticVersion } from './runningVersion';

/** Writes one feedback doc (queued while offline) and says its id, which names its screenshots' folder (2026-11-30). */
export function sendFeedbackDoc(payload: FeedbackPayload): { result: FeedbackSendResult; id: string | null } {
  try {
    const fields = { ...FeedbackPayloads.toFields(payload), createdAt: serverTimestamp() };
    const r = doc(collection(getFirestore(), FeedbackLimits.COLLECTION));
    setDoc(r, fields).catch(() => {});
    return { result: FeedbackSendResults.sent, id: r.id };
  } catch {
    return { result: FeedbackSendResults.failed(), id: null };
  }
}

export const feedbackSender: FeedbackSender = {
  async send(payload) {
    return sendFeedbackDoc(payload).result;
  },
};

const STATUS_LIMIT = 50;

export const feedbackStatus: FeedbackStatusReader = {
  async mine(uid: string): Promise<readonly MyFeedback[] | null> {
    if (uid === '') return null;
    try {
      const read = getDocs(query(collection(getFirestore(), FeedbackLimits.COLLECTION), where('uid', '==', uid), limit(STATUS_LIMIT)));
      const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 10_000));
      const snap = await Promise.race([read, timeout]);
      return MyFeedbacks.newestFirst(
        snap.docs.map((d) => {
          const f = d.data() as Record<string, unknown>;
          const at = f.createdAt as { toMillis?: () => number } | number | null | undefined;
          const millis = typeof at === 'number' ? at : typeof at?.toMillis === 'function' ? at.toMillis() : null;
          return MyFeedbacks.fromFields(d.id, f, millis);
        }),
      );
    } catch {
      return null;
    }
  },
};

/** What the phone says about itself (auto-filled into feedback, never typed). appVersion names the update that is
 * running too: "2.0.0 (1013) · update 12.02.26.9a" (runningVersion.ts). */
export function currentDeviceInfo(): DeviceInfo {
  const c = Platform.constants as { Model?: string; Manufacturer?: string; Release?: string };
  // As Flutter's DiagnosticsChannel: "<manufacturer> <model>" (distinct, blanks dropped), "Android 16 (API 36)".
  const device = [...new Set([c.Manufacturer, c.Model].filter((s): s is string => s !== undefined && s.trim() !== ''))].join(' ');
  const os = Platform.OS === 'android' ? `Android ${c.Release ?? ''} (API ${String(Platform.Version)})` : `iOS ${String(Platform.Version)}`;
  return deviceInfo(diagnosticVersion(), device === '' ? 'unknown' : device, os);
}
