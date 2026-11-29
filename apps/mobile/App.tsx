// Phase 0 spike screen: shows what the Expo build finds of the Flutter app's data on this phone, and which update
// it is running (to see an EAS Update land). Replaced by the real app shell in Phase 5.
import { StatusBar } from 'expo-status-bar';
import * as Updates from 'expo-updates';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { runTakeoverProbe, type ProbeReport } from './src/data/takeoverProbe';

export default function App() {
  const [report, setReport] = useState<ProbeReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    runTakeoverProbe().then(setReport, (e: unknown) => setError(String(e)));
  }, []);

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.title}>Coquina 2 (Expo) takeover check</Text>
      <Text style={styles.line}>Update: {Updates.updateId ?? 'embedded'} ({Updates.channel ?? 'no channel'})</Text>
      {error && <Text style={styles.bad}>{error}</Text>}
      {!report && !error && <Text style={styles.line}>Checking...</Text>}
      {report && (
        <>
          <Text style={styles.line}>Files: {report.filesDir}</Text>
          <Text style={styles.line}>Database: {report.recipeDb}</Text>
          <Text style={styles.line}>Flutter data here: {report.flutterTookOver ? 'yes' : 'no'}</Text>
          {report.room && <Text style={styles.line}>recipe.db: {JSON.stringify(report.room)}</Text>}
          {report.roomError && <Text style={styles.bad}>recipe.db: {report.roomError}</Text>}
          {report.counts && <Text style={styles.line}>Rows: {JSON.stringify(report.counts)}</Text>}
          {report.settingsError && <Text style={styles.bad}>Settings: {report.settingsError}</Text>}
          {report.settings && (
            <Text style={styles.line}>
              Settings ({Object.keys(report.settings).length}):{'\n'}
              {Object.entries(report.settings)
                .map(([k, v]) => `${k} = ${k.includes('uid') ? '(set)' : v}`)
                .join('\n')}
            </Text>
          )}
        </>
      )}
      <StatusBar style="auto" />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 24, paddingTop: 64, gap: 8 },
  title: { fontSize: 20, fontWeight: '700' },
  line: { fontSize: 14 },
  bad: { fontSize: 14, color: '#b00020' },
});
