// Hands-free Cook mode (Flutter cooking_screen.dart _toggleHandsFree / _explainHandsFree / _downloadVoicePack / _obey,
// Todd's changes 1.0.6, 1.0.22, 1.0.26 and 1.0.39): the mic in the top bar, the listening loop (core HandsFree), what
// each spoken command does, and why it can't run with "Download" when the offline voice pack would help. Reads with a
// natural voice when one is picked in Settings and Advanced features allow it, else with the phone's own voice.
import {
  AdvancedFeatures,
  HandsFree,
  HandsFreeWords,
  KitchenTimers,
  NaturalVoiceIO,
  VoicePack,
  handsFreeMessage,
  isNaturalVoice,
  kotlinLowercase,
  recipeKeyOf,
  type DataContainer,
  type HandsFreeTrouble,
  type KitchenTimer,
  type NaturalVoice,
  type VoiceCommand,
} from '@coquina/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Platform, Pressable, ToastAndroid } from 'react-native';
import { Text } from './typography';
import { phoneVoice } from '../../modules/coquina-voice';
import { voicePack } from '../services/voice';
import { Icon } from './icons';

const toast = (m: string): void => (Platform.OS === 'android' ? ToastAndroid.show(m, ToastAndroid.LONG) : Alert.alert(m));

/** What Cook mode gives the loop: where it is and how to move. */
export interface CookControls {
  /** The page shown: 0..steps-1, steps = "You made it!". */
  readonly page: number;
  readonly steps: number;
  goTo(page: number): void;
  /** A step's text with the amounts written in, as on screen. */
  textOf(step: number): string;
  /** The ingredient lines, as the recipe page lists them. */
  readonly ingredients: readonly string[];
  /** The first timer in the shown step, started; null when it has none. */
  startTimer(): string | null;
  readonly timers: readonly KitchenTimer[];
  cancelTimer(id: string): void;
}

export function useHandsFree(data: DataContainer, recipeId: string, natural: NaturalVoice | null, controls: CookControls) {
  const [on, setOn] = useState(false);
  const live = useRef(controls);
  live.current = controls;
  const mounted = useRef(true);
  const hands = useMemo(() => {
    const allowed = (): boolean =>
      data.settings.advancedFeaturesEnabled.value !== false && !AdvancedFeatures.parse(data.settings.advancedOff.value).has('voice');
    const out =
      natural === null
        ? phoneVoice
        : new NaturalVoiceIO(phoneVoice, natural, () => {
            const v = data.settings.cookVoice();
            return allowed() && isNaturalVoice(v) ? v : null;
          }, recipeKeyOf(recipeId));
    return new HandsFree(out, voicePack());
  }, [data, recipeId, natural]);

  useEffect(() => {
    mounted.current = true;
    natural?.reset();
    const sub = natural?.notice.subscribe((text) => text !== null && mounted.current && toast(text));
    return () => {
      mounted.current = false;
      sub?.close();
      void hands.stop();
    };
  }, [hands, natural]);

  const obey = async (command: VoiceCommand): Promise<void> => {
    const c = live.current;
    const last = c.steps === 0 ? 0 : c.steps - 1;
    const current = Math.min(c.page, last);
    switch (command.kind) {
      case 'Next':
        if (c.page < c.steps) c.goTo(c.page + 1); // past the last step: "You made it!"
        return;
      case 'Back':
        if (c.page > 0) c.goTo(c.page - 1);
        return;
      case 'GoTo':
        if (command.step >= 1 && command.step <= c.steps) c.goTo(command.step - 1);
        return;
      case 'Read': {
        if (c.steps === 0) return;
        const i = command.step === null ? current : command.step - 1;
        if (i < 0 || i > last) return;
        if (i !== current) c.goTo(i);
        await hands.say(`Step ${i + 1}. ${c.textOf(i)}`);
        return;
      }
      case 'Quiet':
        await hands.io.stopSpeaking();
        return;
      case 'StartTimer': {
        if (c.steps === 0 || c.page > last) return;
        const label = c.startTimer();
        await hands.say(label === null ? 'This step has no time to start.' : `Started the ${kotlinLowercase(label)} timer.`);
        return;
      }
      case 'StopTimer': {
        const now = Date.now();
        const running = c.timers.filter((t) => !KitchenTimers.isFinished(t, now));
        if (running.length === 0) {
          await hands.say('No timer is running.');
          return;
        }
        const newest = running.reduce((a, b) => (a.endsAtMillis >= b.endsAtMillis ? a : b));
        c.cancelTimer(newest.id);
        await hands.say(`Stopped the ${kotlinLowercase(newest.label)} timer.`);
        return;
      }
      case 'Ingredients':
        await hands.say(c.ingredients.length === 0 ? 'This recipe lists no ingredients.' : `Ingredients. ${c.ingredients.join('. ')}.`);
        return;
    }
  };

  const explain = async (why: HandsFreeTrouble): Promise<void> => {
    const offered = await hands.packOffered();
    if (!mounted.current) return;
    const m = handsFreeMessage(why, { packOffered: offered, iPhone: Platform.OS === 'ios' });
    Alert.alert(m.title, m.body, m.offerPack ? [{ text: 'Not now', style: 'cancel' }, { text: `Download (${VoicePack.SIZE_LABEL})`, onPress: () => void download() }] : [{ text: 'OK' }]);
  };

  const download = async (): Promise<void> => {
    const pack = voicePack();
    if (pack === null) return;
    toast(HandsFreeWords.downloading);
    const ok = await pack.download();
    if (!mounted.current) return;
    if (!ok) {
      const s = pack.state.value;
      toast(s.kind === 'Failed' ? s.message : "Couldn't download the voice pack");
      return;
    }
    if (!hands.on) await toggle();
  };

  const toggle = async (): Promise<void> => {
    if (hands.on) {
      setOn(false);
      await hands.stop();
      return;
    }
    const trouble = await hands.start(obey, (why) => {
      if (!mounted.current) return;
      setOn(false);
      void explain(why);
    });
    if (!mounted.current) {
      void hands.stop();
      return;
    }
    if (trouble !== null) {
      await explain(trouble);
      return;
    }
    setOn(true);
    toast(HandsFreeWords.listening(hands.engine));
  };

  return { on, toggle };
}

/** The mic in Cook mode's top bar (filled while listening). */
export function HandsFreeButton({ on, onPress, color }: { on: boolean; onPress: () => void; color: string }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={on ? 'Stop hands-free' : 'Hands-free: control by voice'} accessibilityState={{ selected: on }} style={{ padding: 8 }}>
      <Icon name={on ? 'mic_rounded' : 'mic_none_rounded'} size={24} color={color} />
    </Pressable>
  );
}
