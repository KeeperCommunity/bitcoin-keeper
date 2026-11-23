"""Host review of the Maestro scenario and its production selectors."""
import json
from pathlib import Path
import re
import unittest

import yaml


NATIVE = Path(__file__).resolve().parents[1] / 'native'
ROOT = NATIVE.parents[1]


def steps(flow):
    header, commands = yaml.safe_load_all((NATIVE / flow).read_text())
    assert header['appId'] == '${APP_ID}'
    return commands


class MobileWalletVisibilityFlow(unittest.TestCase):
    def test_both_hide_paths_require_the_same_cold_round_trip(self):
        parent = steps('product_vault_acceptance.yaml')
        inserted = parent.index({'runFlow': 'product_mobile_wallet_visibility.yaml'})
        stage = parent[inserted - 1]['runScript']['env']['STAGE']
        self.assertEqual(stage, 'real_two_of_two_vault_created')
        actions = steps('product_mobile_wallet_visibility.yaml')
        post = {'runFlow': 'product_mobile_wallet_restore.yaml'}
        settings_hide = {'tapOn': {'id': 'btn_setting_Hide wallet'}}
        manage_hide = {'tapOn': {'id': 'btnHide', 'below': 'Mobile Wallet', 'above': 'R5 Reference Vault'}}
        self.assertEqual(actions.count(post), 2)
        self.assertLess(actions.index(settings_hide), actions.index(post))
        self.assertLess(actions.index(post), actions.index(manage_hide))
        self.assertEqual(actions[-1], post)
        translations = json.loads((ROOT / 'src/context/Localization/language/en.json').read_text())
        toast = actions[actions.index(settings_hide) + 1]['extendedWaitUntil']['visible']
        self.assertTrue(re.fullmatch(toast, translations['wallet']['walletHiddenSuccessMessage']))
        manage = steps('product_open_manage_wallets.yaml')
        self.assertIn({'tapOn': {'id': 'btn_setting_' + translations['wallet']['ManageWallets']}}, manage)

    def test_hidden_and_restored_checks_surround_cold_launches_and_native_auth(self):
        actions = steps('product_mobile_wallet_restore.yaml')
        stopped = [i for i, action in enumerate(actions) if action == 'stopApp']
        self.assertEqual(len(stopped), 2)
        swipe = next(i for i, action in enumerate(actions) if 'swipe' in action)
        overlay = {'id': 'modal_loading'}
        self.assertEqual(actions[swipe - 1]['extendedWaitUntil']['notVisible'], overlay)
        self.assertEqual(actions[swipe + 1]['extendedWaitUntil']['visible'], overlay)
        self.assertEqual(actions[swipe + 2]['extendedWaitUntil']['notVisible'], overlay)
        hidden = {'assertNotVisible': '(?:Hot Wallet, Single-Key, )?Mobile Wallet'}
        sentinel = {'assertVisible': '(?:Multi-key, )?2(?: of |-of-)2, R5 Reference Vault'}
        for segment in (actions[:swipe], actions[swipe:stopped[0]], actions[stopped[0]:stopped[1]]):
            self.assertIn(hidden, segment)
            self.assertIn(sentinel, segment)
        self.assertEqual(actions[stopped[0] + 1], 'launchApp')
        reveal = actions.index({'tapOn': 'Show hidden wallets'})
        unhide = actions.index({'tapOn': {'id': 'btnUnhide'}})
        deny = next(i for i, action in enumerate(actions) if isinstance(action, dict)
                    and action.get('extendedWaitUntil', {}).get('visible') == 'Incorrect Passcode, Try Again!')
        pin = {'runFlow': 'product_vault_pin.yaml'}
        self.assertIn(pin, actions[reveal:unhide])
        self.assertGreater(deny, unhide)
        self.assertIn(pin, actions[deny:stopped[1]])
        self.assertEqual(actions[stopped[1] + 1], {'runFlow': {
            'file': 'product_vault_login.yaml', 'env': {'WALLET_COUNT': '2'}}})
        self.assertEqual(actions[-1], sentinel)
