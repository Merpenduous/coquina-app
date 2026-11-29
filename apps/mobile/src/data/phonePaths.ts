// The phone's real data folders as an AppPaths (the same files the Flutter app uses; see packages/core appPaths.ts).
import { AppPaths } from '@coquina/core';
import { Paths } from 'expo-file-system';
import { Platform } from 'react-native';

const plain = (uri: string): string => decodeURI(uri.replace(/^file:\/\//, '')).replace(/\/+$/, '');

export function phonePaths(): AppPaths {
  const documents = plain(Paths.document.uri);
  const cache = plain(Paths.cache.uri);
  if (Platform.OS === 'ios') {
    // Documents -> <container>; Flutter's filesDir was <container>/Library/Application Support.
    const container = documents.substring(0, documents.lastIndexOf('/'));
    return new AppPaths(`${container}/Library/Application Support`, cache);
  }
  // Android: Paths.document is Context.getFilesDir(), exactly Flutter's getApplicationSupportDirectory().
  return new AppPaths(documents, cache);
}
