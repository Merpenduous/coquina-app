// Which box the Recipes tab shows (Me or the family's), so Import can offer to put recipes there (Todd, 2026-12-01:
// "When selecting a file to import, it should ask where you would like to import it to").
import { MutableStateFlow } from '@coquina/core';

export const currentBox = new MutableStateFlow<'me' | 'family'>('me');
