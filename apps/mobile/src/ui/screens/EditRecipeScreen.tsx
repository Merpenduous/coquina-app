// Add a recipe ("Write my own": paste it all, or type it in) and the check screen it leads to, which is also Edit
// (Flutter features/add write_own_screen.dart and check_screen.dart). The rules are the core's recipeEditor.
import {
  checkedRecipe,
  checkFieldsOf,
  COURSE_LABELS,
  COURSES,
  digitsOnly,
  DuplicateChecker,
  lineItems,
  splitPaste,
  typedToRecipe,
  type CheckFields,
  type Course,
  type DataContainer,
  type Recipe,
} from '@coquina/core';
import { useMemo, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { BackBar, Button, Chip } from '../components';
import { radius, space, useTheme } from '../theme';

type Mode = 'paste' | 'type';

export function EditRecipeScreen({ data, editingId, onDone }: { data: DataContainer; editingId: string | null; onDone: (savedId: string | null) => void }) {
  const editing = editingId === null ? null : data.recipes.get(editingId);
  const [base, setBase] = useState<Recipe | null>(editing);
  return base === null ? <WriteOwn onClose={() => onDone(null)} onNext={setBase} /> : <Check data={data} base={base} editingId={editing === null ? null : editingId} onDone={onDone} />;
}

function Field({ label, value, onChange, multiline, numeric, error }: { label: string; value: string; onChange: (s: string) => void; multiline?: boolean; numeric?: boolean; error?: string | null }) {
  const t = useTheme();
  return (
    <View style={{ flex: numeric ? 1 : undefined, gap: 4 }}>
      <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={(s) => onChange(numeric ? digitsOnly(s) : s)}
        multiline={multiline}
        keyboardType={numeric ? 'number-pad' : 'default'}
        textAlignVertical={multiline ? 'top' : 'center'}
        accessibilityLabel={label}
        style={[styles.input, multiline && styles.multiline, { color: t.onSurface, borderColor: error ? t.error : t.outlineVariant, backgroundColor: t.surface }]}
      />
      {error ? <Text style={{ color: t.error, fontSize: 13 }}>{error}</Text> : null}
    </View>
  );
}

function CourseChips({ selected, onToggle }: { selected: readonly Course[]; onToggle: (c: Course) => void }) {
  return (
    <View style={styles.chips}>
      {COURSES.map((c) => (
        <Chip key={c} label={COURSE_LABELS[c]} selected={selected.includes(c)} onPress={() => onToggle(c)} />
      ))}
    </View>
  );
}

const toggled = (list: readonly Course[], c: Course): Course[] => (list.includes(c) ? list.filter((x) => x !== c) : [...list, c]);

function WriteOwn({ onClose, onNext }: { onClose: () => void; onNext: (r: Recipe) => void }) {
  const t = useTheme();
  const [mode, setMode] = useState<Mode>('paste');
  const [paste, setPaste] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [titleError, setTitleError] = useState(false);
  const [prep, setPrep] = useState('');
  const [cook, setCook] = useState('');
  const [total, setTotal] = useState('');
  const [serves, setServes] = useState('');
  const [ingredients, setIngredients] = useState('');
  const [steps, setSteps] = useState('');
  const [courses, setCourses] = useState<Course[]>([]);
  const dirty = paste.trim() !== '' || title.trim() !== '' || ingredients.trim() !== '' || steps.trim() !== '';

  const close = (): void => {
    if (!dirty) return onClose();
    Alert.alert('Discard this recipe?', 'What you wrote is not saved.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: onClose },
    ]);
  };

  const next = (): void => {
    if (mode === 'paste') {
      const r = splitPaste(paste);
      if ('error' in r) setError(r.error);
      else onNext(r.recipe);
      return;
    }
    const r = typedToRecipe({ title, serves, prep, cook, total, ingredients, steps, courses });
    if (r === null) setTitleError(true);
    else onNext(r);
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title="Write my own" onBack={close} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <View style={styles.chips}>
          <Chip label="Paste it all" selected={mode === 'paste'} onPress={() => setMode('paste')} />
          <Chip label="Type it in" selected={mode === 'type'} onPress={() => setMode('type')} />
        </View>
        {mode === 'paste' ? (
          <TextInput
            value={paste}
            onChangeText={(s) => {
              setPaste(s);
              setError(null);
            }}
            multiline
            textAlignVertical="top"
            placeholder="Paste the whole recipe: title, ingredients and steps. We'll split it up."
            placeholderTextColor={t.onSurfaceVariant}
            style={[styles.input, { minHeight: 320, color: t.onSurface, borderColor: t.outlineVariant, backgroundColor: t.surface }]}
          />
        ) : (
          <>
            <Field label="Title" value={title} onChange={(s) => (setTitle(s), setTitleError(false))} error={titleError ? 'Give it a title.' : null} />
            <View style={styles.row}>
              <Field label="Prep" value={prep} onChange={setPrep} numeric />
              <Field label="Cook" value={cook} onChange={setCook} numeric />
              <Field label="Total" value={total} onChange={setTotal} numeric />
              <Field label="Serves" value={serves} onChange={setServes} numeric />
            </View>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Times in minutes.</Text>
            <CourseChips selected={courses} onToggle={(c) => setCourses(toggled(courses, c))} />
            <Field label="Ingredients (one per line)" value={ingredients} onChange={setIngredients} multiline />
            <Field label="Steps (one per line)" value={steps} onChange={setSteps} multiline />
          </>
        )}
        {error !== null && <Text style={{ color: t.error }}>{error}</Text>}
        <Button label={mode === 'paste' ? 'Split it up' : 'Next: check it'} onPress={next} />
      </ScrollView>
    </View>
  );
}

function Check({ data, base, editingId, onDone }: { data: DataContainer; base: Recipe; editingId: string | null; onDone: (savedId: string | null) => void }) {
  const t = useTheme();
  const [f, setF] = useState<CheckFields>(() => checkFieldsOf(base));
  const [tag, setTag] = useState('');
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<CheckFields>): void => setF({ ...f, ...patch });
  const duplicate = useMemo(() => (editingId !== null ? null : DuplicateChecker.find(base, data.recipes.all())), [base, data, editingId]);

  const save = (): void => {
    if (f.title.trim() === '') return setError('Give it a title.');
    if (lineItems(f.ingredients).length === 0 && lineItems(f.steps).length === 0) return setError('Add an ingredient or a step.');
    try {
      const saved = data.recipes.save(checkedRecipe(base, f, editingId));
      onDone(saved.id);
    } catch {
      setError("Couldn't save that. Try again.");
    }
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title={editingId === null ? 'Check the recipe' : 'Edit recipe'} onBack={() => onDone(null)} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {duplicate !== null && (
          <View style={[styles.note, { backgroundColor: t.tertiaryContainer }]}>
            <Text style={{ color: t.onSurface }}>
              {duplicate.reason === 'SAME_SOURCE_URL' ? 'You already saved this page as ' : 'This looks like '}“{duplicate.existing.title}”. Save it anyway?
            </Text>
          </View>
        )}
        <Field label="Title" value={f.title} onChange={(title) => set({ title })} />
        <View style={styles.row}>
          <Field label="Prep" value={f.prep} onChange={(prep) => set({ prep })} numeric />
          <Field label="Cook" value={f.cook} onChange={(cook) => set({ cook })} numeric />
          <Field label="Total" value={f.total} onChange={(total) => set({ total })} numeric />
          <Field label="Serves" value={f.servings} onChange={(servings) => set({ servings })} numeric />
        </View>
        <CourseChips selected={f.courses} onToggle={(c) => set({ courses: toggled(f.courses, c) })} />
        <Field label={`Ingredients (${lineItems(f.ingredients).length})`} value={f.ingredients} onChange={(ingredients) => set({ ingredients })} multiline />
        <Field label={`Steps (${lineItems(f.steps).length})`} value={f.steps} onChange={(steps) => set({ steps })} multiline />
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Tags</Text>
        <View style={styles.chips}>
          {f.tags.map((x) => (
            <Chip key={x} label={`${x} ✕`} selected onPress={() => set({ tags: f.tags.filter((y) => y !== x) })} />
          ))}
        </View>
        <View style={styles.row}>
          <TextInput
            value={tag}
            onChangeText={setTag}
            onSubmitEditing={() => {
              const n = tag.trim();
              if (n !== '' && !f.tags.some((x) => x.toLowerCase() === n.toLowerCase())) set({ tags: [...f.tags, n] });
              setTag('');
            }}
            placeholder="Add a tag"
            placeholderTextColor={t.onSurfaceVariant}
            style={[styles.input, { flex: 1, color: t.onSurface, borderColor: t.outlineVariant, backgroundColor: t.surface }]}
          />
        </View>
        {error !== null && <Text style={{ color: t.error }}>{error}</Text>}
        <Button label={editingId === null ? 'Save to my box' : 'Save changes'} onPress={save} />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: space.lg, gap: space.md, paddingBottom: space.xl * 3 },
  row: { flexDirection: 'row', gap: space.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  input: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 16 },
  multiline: { minHeight: 140 },
  note: { borderRadius: radius.md, padding: space.md },
});
