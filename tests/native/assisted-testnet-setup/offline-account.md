# Fresh-device Assisted Testnet4 recovery

Keep the original disposable installation and its files. Use a separate, fresh installation of the dedicated Assisted app with the approved public provisioning digest for the same account, Testnet4 network and original service origin. The approval must be within its reviewed window.

1. Set the new installation’s local Keeper PIN and select the approved Testnet4 Electrum node. Stop the disposable Relay and SigningServer. Keep the Testnet4 peer available.
2. From the new Keeper account screen choose **Recover an Assisted trial wallet offline**. Enter the original Keeper account’s 12-word Recovery Key, the independently saved checksummed descriptor and the separate 32-byte Mobile backup credential. Select the public approval and the encrypted Mobile Key file.
3. Choose **Verify files and recover original account**. Keeper derives the original account identity, verifies the native approval and genesis, and authenticates the encrypted Mobile Key and policy before saving local account state. The operation recreates the account’s default local wallet and Recovery Key. Historical Keeper wallets, labels and backup metadata continue to use their own recovery procedure.
4. In **Add Wallet**, select **Import reviewed trial approval**, select the same public approval, then **Restore an Assisted Mobile Key**. Select the owner-held encrypted file and independently supply the descriptor and credential. The normal recovery screen restores the Mobile Key. Check its public identity and the previously funded wallet before continuing the separate physical Mobile plus Coldcard recovery test.

Record only public outcome evidence. Keep the account phrase, recovery credential and encrypted backup contents off task logs. The source host fixtures use disposable adapters. Native PIN, fresh-device file handling, physical Coldcard signatures and observed public Testnet4 recovery remain separate acceptance evidence.
