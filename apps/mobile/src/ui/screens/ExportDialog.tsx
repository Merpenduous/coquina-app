// Export my recipes (Flutter features/export/export_flow.dart, Todd's change 1.0.15): a small sheet with what else to
// include, then "Exporting 120 of 480" with Cancel, and at the end the share sheet (which also saves to Files / Drive /
// Downloads). The file is the .coquina that Import from a file reads back.
import { CoquinaExport, CoquinaExportCancelled, type CoquinaExportOptions, type CoquinaWriteResult, type DataContainer } from '@coquina/core';
import Constants from 'expo-constants';
import { shareAsync } from 'expo-sharing';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, View } from 'react-native';
import { Text } from '../typography';
import { expoFiles } from '../../data/expoFiles';
import { phonePaths } from '../../data/phonePaths';
import { Button } from '../components';
import { radius, space, useTheme } from '../theme';
import { Checkbox } from '../faces';

export const EXPORT_LABEL = 'Export my recipes';
export const EXPORT_BODY = 'One file with every recipe, photo, rating, note and cook. Keep it safe, or open it in Coquina on another phone.';

const appVersion = (): string => {
  const v = Constants.expoConfig?.version ?? '2.0.0';
  const code = Constants.expoConfig?.android?.versionCode;
  return code === undefined ? v : `${v} (${code})`;
};

type Stage =
  | { readonly kind: 'Options' }
  | { readonly kind: 'Running'; readonly done: number; readonly total: number | null }
  | { readonly kind: 'Done'; readonly path: string; readonly result: CoquinaWriteResult }
  | { readonly kind: 'Failed' };

export function ExportDialog({ data, onClose }: { data: DataContainer; onClose: () => void }) {
  const t = useTheme();
  const [stage, setStage] = useState<Stage>({ kind: 'Options' });
  const [opts, setOpts] = useState<CoquinaExportOptions>({ plan: false, pantry: false, grocery: false });
  const cancelled = useRef(false);
  useEffect(
    () => () => {
      cancelled.current = true;
    },
    [],
  );

  const go = async (): Promise<void> => {
    setStage({ kind: 'Running', done: 0, total: null });
    await new Promise((r) => setTimeout(r, 30));
    try {
      const job = CoquinaExport.gather(data, { files: expoFiles, cacheDir: phonePaths().cacheDir, now: new Date(), app: appVersion(), options: opts });
      if (cancelled.current) return;
      const result = await CoquinaExport.write(expoFiles, job, {
        cancelled: () => cancelled.current,
        progress: (done, total) => !cancelled.current && setStage({ kind: 'Running', done, total }),
      });
      if (!cancelled.current) setStage({ kind: 'Done', path: job.outPath, result });
    } catch (e) {
      if (!(e instanceof CoquinaExportCancelled) && !cancelled.current) setStage({ kind: 'Failed' });
    }
  };

  const share = async (path: string): Promise<void> => {
    try {
      await shareAsync(`file://${path}`, { mimeType: 'application/zip', dialogTitle: path.substring(path.lastIndexOf('/') + 1) });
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
      title = 'Exporting';
      body = (
        <View style={{ alignItems: 'center', gap: space.sm }} accessibilityLiveRegion="polite">
          <ActivityIndicator color={t.primary} />
          <Text style={{ color: t.onSurface }}>{stage.total === null ? 'Getting your recipes ready' : `Exporting ${stage.done} of ${stage.total}`}</Text>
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
      title = 'Export ready';
      body = (
        <>
          <Text style={{ color: t.onSurface, fontWeight: '600' }}>{stage.path.substring(stage.path.lastIndexOf('/') + 1)}</Text>
          <Text style={{ color: t.onSurfaceVariant }}>{`${n(stage.result.recipes, 'recipe')}, ${n(stage.result.photos, 'photo')}, ${n(stage.result.cooks, 'cook')}.`}</Text>
          <Text style={{ color: t.onSurface }}>Share it, or save it to your files. To bring it back, use Import from a file.</Text>
        </>
      );
      actions = (
        <>
          <Button label="Share" onPress={() => void share(stage.path)} />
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
