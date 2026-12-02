// Which box the Recipes tab shows (My box, the family's, a Friend Group's or a Cooking Class group's), so every way of
// adding a recipe puts it there (Todd, 2026-12-01: "When selecting a file to import, it should ask where you would like
// to import it to"; 2026-12-02: "when importing recipes, it should go to whatever you have currently selected").
// Values are BoxRefs (core library/importDestination.ts): '' = My box, 'family', 'friends:<fid>' or a group id.
import { MutableStateFlow, MY_BOX, type BoxRef, type SettingsStore } from '@coquina/core';

export const currentBox = new MutableStateFlow<BoxRef>('');

/** The Recipes tab's box id (MY_BOX, its Family chip's id, 'friends:<fid>' or a group id) as a BoxRef. */
export const boxRefOf = (libraryBoxId: string, familyBoxId: string): BoxRef =>
  libraryBoxId === MY_BOX ? '' : libraryBoxId === familyBoxId ? 'family' : libraryBoxId;

/** The name of the box the Recipes tab shows (a Friend Group's or a Cooking Class's; '' for My box and the family). */
export const currentBoxName = new MutableStateFlow<string>('');

/** The Recipes tab moved to [ref] ([name]: a group's name): remembered for this run and on the phone (Settings last_box,
 * last_box_name), so a recipe shared in while Coquina was closed goes to the box the person was last in, and the
 * import screen can name it before the groups have loaded. [remember] false: only this run (the tab is still on its
 * stand-in My box while the box it opens on loads, which must not overwrite the box remembered from last time). */
export function showBox(ref: BoxRef, settings: Pick<SettingsStore, 'setLastBox' | 'setLastBoxName'>, name = '', remember = true): void {
  currentBox.value = ref;
  currentBoxName.value = ref === '' || ref === 'family' ? '' : name;
  if (!remember) return;
  try {
    settings.setLastBox(ref);
    settings.setLastBoxName(currentBoxName.value);
  } catch {
    // the settings file couldn't be written: this run still knows
  }
}
