import { useEffect, useRef } from 'react';
import { AppState, type AppStateStatus, Linking } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useDispatch } from 'react-redux';
import { setHasDeepLink } from 'src/store/reducers/login';
import { autoSyncWallets } from 'src/store/sagaActions/wallets';

import { PASSCODE_TIMEOUT } from './appLockTimeout';

const AppStateHandler = () => {
  const navigation = useNavigation();
  const backgroundSince = useRef<number | null>(null);
  const dispatch = useDispatch();
  const triggeredDeepLink = useRef<string | null>(null);

  useEffect(() => {
    const subscription = Linking.addEventListener('url', (event) => {
      if (event.url) triggeredDeepLink.current = event.url;
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const handleAppStateChange = (nextAppState: AppStateStatus) => {
      // Native events can arrive before React commits another render. Record the
      // first pause and consume it once, before dispatching or resetting navigation.
      if (nextAppState === 'inactive' || nextAppState === 'background') {
        backgroundSince.current ??= Date.now();
      } else if (nextAppState === 'active' && backgroundSince.current !== null) {
        const timedOut = Date.now() - backgroundSince.current > PASSCODE_TIMEOUT;
        backgroundSince.current = null;
        const state = navigation.getState();
        const activeRoute = state?.routes[state.index];
        const notLoginStack = activeRoute?.name !== 'LoginStack';

        if (notLoginStack && timedOut) {
          dispatch(setHasDeepLink(triggeredDeepLink.current));
          triggeredDeepLink.current = null;
          navigation.reset({
            index: 0,
            routes: [
              {
                name: 'LoginStack',
                state: {
                  routes: [{ name: 'Login', params: { fromBackground: true } }],
                },
              },
            ],
          });
        } else if (activeRoute?.name === 'App') {
          // The transient login.isAuthenticated flag is cleared after unlock.
          // Only an active, unlocked app session should poll archived Vaults.
          const childState = activeRoute.state;
          const childRoute = childState?.routes[childState.index || 0];
          if (childRoute?.name !== 'Login') {
            dispatch(autoSyncWallets(false, false, false, undefined, true));
          }
        }
      }
    };

    if (AppState.currentState) handleAppStateChange(AppState.currentState);
    const subscription = AppState.addEventListener('change', handleAppStateChange);
    return () => {
      subscription.remove();
    };
  }, [dispatch, navigation]);

  return null;
};

export default AppStateHandler;
