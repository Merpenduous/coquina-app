// Export my recipes (Flutter features/export/export_flow.dart, Todd's change 1.0.15): a small sheet with what else to
// include, then "Backing up 120 of 480" with Cancel, and at the end the share sheet (which also saves to Files / Drive /
// Downloads). The file is the zip that Import from a file reads back.
//
// Todd (2026-12-01): "make sure our export backs up the photos in the zip", then "do option 1": this is the backup. Every
// photo goes in, including ones only in the account's photo backup (this phone's cached copy first, else downloaded once
// and cached). The zip is written to disk piece by piece. Sharing it records the date of the last backup, which Settings
// shows and the occasional reminder (BackupReminder) reads.
import { CoquinaExport, CoquinaExportCancelled, type CoquinaExportOptions, type CoquinaWriteResult, type DataContainer } from '@coquina/core';
import Constants from 'expo-constants';
import { shareAsync } from 'expo-sharing';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, View } from 'react-native';
import { Text } from '../typography';
import { expoFiles } from '../../data/expoFiles';
import { phonePaths } from '../../data/phonePaths';
import { backedUpPhotoFile, Button } from '../components';
import { radius, space, useTheme } from '../theme';
import { Checkbox } from '../faces';

export const EXPORT_LABEL = 'Back up my recipes';
export const EXPORT_BODY = 'One zip with every recipe and photo. Save it to Google Drive, iCloud Drive, Dropbox or your files, or open it in Coquina on another phone.';

const DATE = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
/** "Last backup Dec 1, 2026" or "Never backed up". */
export const lastBackupLine = (at: number | null): string => (at === null ? 'Never backed up' : `Last backup ${DATE.format(new Date(at))}`);

export const sizeText = (bytes: number): string =>
  bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(1)} GB` : bytes >= 2 ** 20 ? `${(bytes / 2 ** 20).toFixed(bytes >= 100 * 2 ** 20 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const appVersion = (): string => {
  const v = Constants.expoConfig?.version ?? '2.0.0';
  const code = Constants.expoConfig?.android?.versionCode;
  return code === undefined ? v : `${v} (${code})`;
};

type Stage =
  | { readonly kind: 'Options' }
  | { readonly kind: 'Running'; readonly done: number; readonly total: number | null; readonly bytes: number }
  | { readonly kind: 'Done'; readonly path: string; readonly result: CoquinaWriteResult }
  | { readonly kind: 'Failed' };

export function ExportDialog({ data, onClose }: { data: DataContainer; onClose: () => void }) {
  const t = useTheme();
  const [stage, setStage] = useState<Stage>({ kind: 'Options' });
  // A backup takes everything unless unticked.
  const [opts, setOpts] = useState<CoquinaExportOptions>({ plan: true, pantry: true, grocery: true });
  const cancelled = useRef(false);
  useEffect(
    () => () => {
      cancelled.current = true;
    },
    [],
  );

  const go = async (): Promise<void> => {
    setStage({ kind: 'Running', done: 0, total: null, bytes: 0 });
    await new Promise((r) => setTimeout(r, 30));
    try {
      const job = CoquinaExport.gather(data, { files: expoFiles, cacheDir: phonePaths().cacheDir, now: new Date(), app: appVersion(), options: opts });
      if (cancelled.current) return;
      const result = await CoquinaExport.write(expoFiles, job, {
        cancelled: () => cancelled.current,
        cloudPhoto: backedUpPhotoFile,
        progress: (done, total, bytes) => !cancelled.current && setStage({ kind: 'Running', done, total, bytes }),
      });
      if (!cancelled.current) setStage({ kind: 'Done', path: job.outPath, result });
    } catch (e) {
      if (!(e instanceof CoquinaExportCancelled) && !cancelled.current) setStage({ kind: 'Failed' });
    }
  };

  const share = async (path: string): Promise<void> => {
    try {
      await shareAsync(`file://${path}`, { mimeType: 'application/zip', UTI: 'public.zip-archive', dialogTitle: path.substring(path.lastIndexOf('/') + 1) });
      // The share sheet doesn't say whether it was saved; handing it over is the best sign there is.
      data.settings.setLastBackupAt(Date.now());
    } catch {
      // the share sheet was closed
    }
  };

  const n = (count: number, one: string): string => (count === 1 ? `1 ${one}` : `${count} ${one}s`);
  let title: string;
  let body: React.ReactNode;
  let actions: React.ReactNode;
  switch (stage.kind) {
    case 'Options': {
      const tick = (label: string, on: boolean, set: (v: boolean) => void) => (
        <Pressable onPress={() => set(!on)} accessibilityRole="checkbox" accessibilityState={{ checked: on }} style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: 6 }}>
          <Checkbox checked={on} />
          <Text style={{ color: t.onSurface, fontSize: 16 }}>{label}</Text>
        </Pressable>
      );
      title = EXPORT_LABEL;
      body = (
        <>
          <Text style={{ color: t.onSurfaceVariant }}>Every recipe goes in, with its photos, ratings, notes, tags, courses and the times you made it. Also include:</Text>
          {tick('Meal plan', opts.plan, (v) => setOpts({ ...opts, plan: v }))}
          {tick('Pantry', opts.pantry, (v) => setOpts({ ...opts, pantry: v }))}
          {tick('Grocery list', opts.grocery, (v) => setOpts({ ...opts, grocery: v }))}
        </>
      );
      actions = (
        <>
          <Button label="Export" onPress={() => void go()} />
          <Button label="Cancel" kind="outlined" onPress={onClose} />
        </>
      );
      break;
    }
    case 'Running':
      title = 'Backing up';
      body = (
        <View style={{ alignItems: 'center', gap: space.sm }} accessibilityLiveRegion="polite">
          <ActivityIndicator color={t.primary} />
          <Text style={{ color: t.onSurface }}>{stage.total === null ? 'Getting your recipes ready' : `Backing up ${stage.done} of ${stage.total}`}</Text>
          {stage.bytes > 0 && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{sizeText(stage.bytes)} so far</Text>}
        </View>
      );
      actions = (
        <Button
          label="Cancel"
          kind="outlined"
          onPress={() => {
            cancelled.current = true;
            onClose();
          }}
        />
      );
      break;
    case 'Done':
      title = 'Backup ready';
      body = (
        <>
          <Text style={{ color: t.onSurface, fontWeight: '600' }}>{`${stage.path.substring(stage.path.lastIndexOf('/') + 1)}, ${sizeText(stage.result.bytes)}`}</Text>
          <Text style={{ color: t.onSurfaceVariant }}>{`${n(stage.result.recipes, 'recipe')}, ${n(stage.result.photos, 'photo')}, ${n(stage.result.cooks, 'cook')}.`}</Text>
          {stage.result.photosMissing > 0 && (
            <Text style={{ color: t.onSurfaceVariant }}>
              {`${n(stage.result.photosMissing, 'photo')} couldn't be added (not on this phone and not reachable now). Those recipes are in the backup without them.`}
            </Text>
          )}
          <Text style={{ color: t.onSurface }}>Save it somewhere safe: Google Drive, iCloud Drive (Save to Files), Dropbox, OneDrive or email. To bring it back, use Import from a file.</Text>
        </>
      );
      actions = (
        <>
          <Button label="Save or share" onPress={() => void share(stage.path)} />
          <Button label="Done" kind="outlined" onPress={onClose} />
        </>
      );
      break;
    case 'Failed':
      title = "Couldn't export";
      body = <Text style={{ color: t.onSurface }}>Something went wrong, so no file was made. Try again.</Text>;
      actions = <Button label="Close" kind="outlined" onPress={onClose} />;
      break;
  }
  return (
    <Modal transparent animationType="fade" onRequestClose={() => {
        if (stage.kind !== 'Running') onClose();
      }}>
      <View style={{ flex: 1, backgroundColor: '#000a', justifyContent: 'center', padding: space.lg }}>
        <View style={{ backgroundColor: t.surface, borderRadius: radius.lg, padding: space.lg, gap: space.sm }}>
          <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '700' }} accessibilityRole="header">
            {title}
          </Text>
          {body}
          <View style={{ gap: space.xs, marginTop: space.sm }}>{actions}</View>
        </View>
      </View>
    </Modal>
  );
}
