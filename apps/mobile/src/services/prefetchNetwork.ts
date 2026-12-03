// Get today's meals ready (Todd, 2026-12-03; core plan/mealPrefetch.ts): what the phone is on, through expo-network,
// already in every build (photo backup asks it the same way), so nothing native is added. Wi-Fi and Ethernet count as
// unmetered (expo-network can't see a metered Wi-Fi hotspot); mobile data as metered (nothing is fetched); a network
// the phone can't name as unknown (the recipes only, a few KB each, no photos).
import type { PrefetchNetwork } from '@coquina/core';
import { getNetworkStateAsync, NetworkStateType } from 'expo-network';

export async function prefetchNetwork(): Promise<PrefetchNetwork> {
  try {
    const n = await getNetworkStateAsync();
    if (n.isConnected === false || n.type === NetworkStateType.NONE) return 'offline';
    if (n.type === NetworkStateType.WIFI || n.type === NetworkStateType.ETHERNET) return 'unmetered';
    if (n.type === NetworkStateType.CELLULAR) return 'metered';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}
