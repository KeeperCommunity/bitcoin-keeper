import React, { useContext } from 'react';
import { Box, Pressable, useColorMode } from '@gluestack-ui/themed-native-base';
import CopyIcon from 'src/assets/images/copy.svg';
import CopyIconWhite from 'src/assets/images/copy-white.svg';
import ShareIcon from 'src/assets/images/share-arrow-green.svg';
import ShareIconWhite from 'src/assets/images/share-arrow-white.svg';
import { Share, StyleSheet } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import useToastMessage from 'src/hooks/useToastMessage';
import TickIcon from 'src/assets/images/icon_tick.svg';
import { LocalizationContext } from 'src/context/Localization/LocContext';
import { hp, wp } from 'src/constants/responsive';
import Text from 'src/components/KeeperText';
import { captureError } from 'src/services/sentry';

type Props = {
  address: string | null;
};

function ReceiveAddress({ address }: Props) {
  const { colorMode } = useColorMode();
  const { showToast } = useToastMessage();

  const { translations } = useContext(LocalizationContext);
  const { wallet: walletTranslation, common } = translations;

  if (!address) return null;

  const shareAddress = async () => {
    try {
      await Share.share({ message: address });
    } catch (error) {
      captureError(error);
    }
  };

  return (
    <Box
      backgroundColor={`${colorMode}.seashellWhite`}
      style={styles.container}
      borderColor={`${colorMode}.dullGreyBorder`}
    >
      <Pressable
        accessibilityRole="button"
        testID="btn_copy_address"
        style={styles.copyButton}
        onPress={() => {
          Clipboard.setString(address);
          showToast(walletTranslation.addressCopied, <TickIcon />);
        }}
      >
        <Text color={`${colorMode}.GreyText`} style={styles.value}>
          {address}
        </Text>
        {colorMode === 'light' ? <CopyIcon /> : <CopyIconWhite />}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={common.share}
        testID="btn_share_address"
        style={styles.iconContainer}
        onPress={shareAddress}
      >
        {colorMode === 'light' ? <ShareIcon /> : <ShareIconWhite />}
      </Pressable>
    </Box>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    width: '100%',
    borderRadius: 10,
    borderWidth: 1,
    marginVertical: hp(20),
    paddingVertical: hp(5),
    paddingHorizontal: wp(6),
  },
  value: {
    flex: 1,
    marginRight: wp(6),
    fontSize: 12,
    lineHeight: 18,
  },
  iconContainer: {
    borderRadius: 10,
    margin: 2,
    alignItems: 'center',
    justifyContent: 'center',
    width: wp(42),
    height: hp(42),
  },
  copyButton: {
    flex: 1,
    minHeight: hp(42),
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
  },
});

export default ReceiveAddress;
