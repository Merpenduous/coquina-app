// A short message over whatever is on screen. Android has toasts; an iPhone has none (React Native's ToastAndroid
// does nothing there but log a warning), so the same words go in a plain alert, as Ideas, Kroger and hands-free do.
import { Alert, Platform, ToastAndroid } from 'react-native';

export function toast(message: string, long = true): void {
  if (Platform.OS === 'android') ToastAndroid.show(message, long ? ToastAndroid.LONG : ToastAndroid.SHORT);
  else Alert.alert(message);
}
