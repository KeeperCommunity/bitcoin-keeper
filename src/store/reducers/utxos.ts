import { createSlice } from '@reduxjs/toolkit';
import { reduxStorage } from 'src/storage';
import { persistReducer } from 'redux-persist';
import { NetworkType } from 'src/services/wallets/enums';

export type ManualCoinChoiceStatus = 'committed' | 'alreadySet' | 'staleTarget' | 'localFailure';
export type ManualCoinChoiceResult = {
  requestId: string; appId: string; accountSession: number; networkType: NetworkType;
  entityId: string; txId: string; vout: number; spendability: string;
  status: ManualCoinChoiceStatus;
};

const initialState: {
  syncingUTXOs: boolean;
  apiError: any;
  pendingDustToast: string | null;
  manualCoinChoiceResult: ManualCoinChoiceResult | null;
} = {
  syncingUTXOs: false,
  apiError: null,
  pendingDustToast: null,
  manualCoinChoiceResult: null,
};

const utxoSlice = createSlice({
  name: 'utxos',
  initialState,
  reducers: {
    setSyncingUTXOs: (state, action) => {
      state.syncingUTXOs = action.payload;
    },
    setSyncingUTXOError: (state, action) => {
      state.apiError = action.payload;
    },
    resetState: (state) => {
      state = initialState;
    },
    setPendingDustToast: (state, action: { payload: string }) => {
      state.pendingDustToast = action.payload;
    },
    clearDustToast: (state) => {
      state.pendingDustToast = null;
    },
    setManualCoinChoiceResult: (state, action: { payload: ManualCoinChoiceResult | null }) => {
      state.manualCoinChoiceResult = action.payload;
    },
  },
});

export const { setSyncingUTXOs, setSyncingUTXOError, resetState, setPendingDustToast, clearDustToast,
  setManualCoinChoiceResult } = utxoSlice.actions;

const utxoPersistConfig = {
  key: 'utxos',
  storage: reduxStorage,
  blacklist: ['syncingUTXOs', 'apiError', 'pendingDustToast', 'manualCoinChoiceResult'],
};

export default persistReducer(utxoPersistConfig, utxoSlice.reducer);
