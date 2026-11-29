// Where learned import formats live (Flutter services/importfile/learned_formats.dart): this phone's
// files/learned-formats.json and everyone's Firestore importFormats/* (read by anyone signed in, written only by the
// saveImportFormat function). One book for the app, so the shared list is fetched once per run.
import { getApp } from '@react-native-firebase/app';
import { collection, getDocs, getFirestore, limit, query } from '@react-native-firebase/firestore';
import { getFunctions, httpsCallable } from '@react-native-firebase/functions';
import { LearnedFormat, LearnedFormatBook, type LearnedFormatsRemote } from '@coquina/core';
import { expoFiles } from '../data/expoFiles';
import { phonePaths } from '../data/phonePaths';

const remote: LearnedFormatsRemote = {
  async fetch() {
    const read = getDocs(query(collection(getFirestore(), 'importFormats'), limit(200)));
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 6_000));
    const snap = await Promise.race([read, timeout]);
    return snap.docs.map((d) => LearnedFormat.fromJson(d.data(), d.id)).filter((f): f is LearnedFormat => f !== null);
  },
  async save(f) {
    await httpsCallable(getFunctions(getApp(), 'us-central1'), 'saveImportFormat')({ mapping: f.toJson() });
  },
};

let book: LearnedFormatBook | null = null;

export function learnedFormats(): LearnedFormatBook {
  book ??= new LearnedFormatBook(expoFiles, LearnedFormatBook.pathIn(phonePaths().filesDir), remote);
  return book;
}
