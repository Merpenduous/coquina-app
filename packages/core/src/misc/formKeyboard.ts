// The keyboard on a form screen (apps/mobile/src/ui/formKeyboard.tsx). A tester on an iPhone (2026-12-26, Write my
// own): "My keyboard won't disappear when I go to add my own recipe. I can't go to the next step." An iPhone's
// keyboard has no key that closes it over a box of several lines (Return starts a new line), and an iPhone does not
// make room for its keyboard: it lies over the bottom of the screen, where the button for the next step was. Android
// mostly makes the room itself and has Back to close the keyboard.
//
// So every screen with something to type: makes room for the keyboard where the phone does not, shows a "Hide
// keyboard" button just above the keyboard while it is up, and lets a drag down the form push the keyboard away on an
// iPhone.

/** react-native's Platform.OS. */
export type FormOs = 'ios' | 'android' | (string & {});

export const FormKeyboard = {
  /** KeyboardAvoidingView's behavior, on both phones: pad the screen by as much of it as the keyboard covers. That is
   * the keyboard's height on an iPhone, and nothing on an Android window the phone already resized, so no room is
   * given twice; an Android window that was not resized (a full-screen Modal, edge to edge) gets its room too. */
  avoiding(): 'padding' {
    return 'padding';
  },

  /** ScrollView's keyboardDismissMode: on an iPhone a drag down into the keyboard takes it away with the finger. Left
   * alone on Android, where scrolling a long form to read another box should not close the keyboard. */
  dismissMode(os: FormOs): 'interactive' | 'none' {
    return os === 'ios' ? 'interactive' : 'none';
  },

  /** The events that say the keyboard is up or gone: an iPhone says so as it starts to move (the button is there as
   * the keyboard arrives); Android only tells once it has. */
  events(os: FormOs): { readonly show: 'keyboardWillShow' | 'keyboardDidShow'; readonly hide: 'keyboardWillHide' | 'keyboardDidHide' } {
    return os === 'ios' ? { show: 'keyboardWillShow', hide: 'keyboardWillHide' } : { show: 'keyboardDidShow', hide: 'keyboardDidHide' };
  },

  /** Whether the "Hide keyboard" button shows: whenever the keyboard is up, on both phones and for every kind of box
   * (a number pad has no key that closes it either). */
  hideButton(o: { keyboardUp: boolean }): boolean {
    return o.keyboardUp;
  },
};
