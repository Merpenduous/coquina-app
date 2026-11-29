// The one-time question before a person's first advanced feature (Flutter features/common/ai_consent_sheet.dart; App
// Store 5.1.2(i)): it names the AI provider and says what is sent. "Not now", or dismissing it, sends nothing. AiGate
// asks through this, so every advanced feature gets it. Same words as the Flutter sheet.
import { Alert } from 'react-native';

export const AI_CONSENT = {
  title: 'Before you use Advanced features',
  provider: 'Advanced features use Claude, an AI service from Anthropic.',
  sent: "To make each answer, the recipe text you are working on, and any photos you choose, are sent through Coquina's server to Anthropic.",
  training: 'Anthropic does not use them to train its AI models.',
  ask: 'Nothing is sent until you tap Allow. You can change your mind by not using these features.',
};

/** True = Allow. */
export function askAiConsent(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      AI_CONSENT.title,
      [AI_CONSENT.provider, AI_CONSENT.sent, AI_CONSENT.training, AI_CONSENT.ask].join('\n\n'),
      [
        { text: 'Not now', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Allow', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}
