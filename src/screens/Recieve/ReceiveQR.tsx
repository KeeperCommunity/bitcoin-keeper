import React from 'react';
import { Box, useColorMode } from '@gluestack-ui/themed-native-base';
import { StyleSheet } from 'react-native';
import { hp, wp } from 'src/constants/responsive';
import KeeperQRCode from 'src/components/KeeperQRCode';

type Props = {
  qrValue: string | null;
  qrSize?: number;
};

function ReceiveQR({ qrValue, qrSize }: Props) {
  const { colorMode } = useColorMode();

  return (
    <Box
      testID="view_recieveAddressQR"
      style={styles.qrWrapper}
      background={`${colorMode}.fadedGray`}
      borderColor={`${colorMode}.fadedGray`}
    >
      {qrValue && (
        <KeeperQRCode
          qrData={qrValue}
          logoBackgroundColor="transparent"
          size={qrSize || wp(205)}
          showLogo
        />
      )}
    </Box>
  );
}

const styles = StyleSheet.create({
  qrWrapper: {
    marginTop: hp(10),
    alignItems: 'center',
    alignSelf: 'center',
  },
});

export default ReceiveQR;
