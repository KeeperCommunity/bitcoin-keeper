import React from 'react';
import { Box, useColorMode, View } from '@gluestack-ui/themed-native-base';
import Text from 'src/components/KeeperText';
import { StyleSheet, type TextProps, TouchableOpacity } from 'react-native';
import { hp, windowWidth, wp } from 'src/constants/responsive';
import CircleIconWrapper from 'src/components/CircleIconWrapper';
import usePlan from 'src/hooks/usePlan';
import RightArrowIcon from 'src/assets/images/icon_arrow.svg';
import WhiteRightArrowIcon from 'src/assets/images/whiteRightIcon.svg';
import Colors from 'src/theme/Colors';

interface SettingCardItemProps {
  title?: string;
  description?: string;
  expandDescription?: boolean;
  icon?: React.ReactNode;
  rightIcon?: React.ReactNode;
  isDiamond?: boolean;
  isHodler?: boolean;
  showDot?: boolean;
  testID?: string;
  onPress?: () => void;
  onRightPress?: () => void;
}

interface SettingCardProps extends Pick<TextProps, 'allowFontScaling'> {
  backgroundColor?: string;
  borderColor?: any;
  header?: string;
  titleColor?: string;
  subtitleColor?: string;
  items: SettingCardItemProps[];
}

const SettingCard: React.FC<SettingCardProps> = ({
  backgroundColor = 'transparent',
  borderColor,
  titleColor,
  subtitleColor,
  allowFontScaling = false,
  header,
  items,
}) => {
  const { colorMode } = useColorMode();
  const isDarkMode = colorMode === 'dark';
  const { isOnL3Above, isOnL2Above } = usePlan();

  return (
    <>
      {header && (
        <Box style={{ paddingHorizontal: wp(21) }}>
          <Text
            accessibilityRole="header"
            allowFontScaling={allowFontScaling}
            color={isDarkMode ? `${colorMode}.headerWhite` : `${colorMode}.BrownNeedHelp`}
            fontSize={14}
            semiBold
            style={styles.header}
          >
            {header}
          </Text>
        </Box>
      )}
      <Box
        style={styles.Wrapper}
        borderWidth={1}
        backgroundColor={backgroundColor}
        borderColor={borderColor}
      >
        {items.map((item, index) => {
          const applyDiamondCheck = item?.isHodler
            ? isOnL2Above
            : item?.isDiamond
            ? isOnL3Above
            : true;
          const itemPressHandler = item.onPress || item.onRightPress;

          return (
            <React.Fragment key={index}>
              <TouchableOpacity
                onPress={applyDiamondCheck ? itemPressHandler : null}
                disabled={!applyDiamondCheck}
                testID={item.testID ?? `btn_setting_${item.title}`}
                accessibilityLabel={item.rightIcon ? undefined : item.title}
                accessibilityHint={item.rightIcon ? undefined : item.description}
              >
                <Box style={styles.Container}>
                  <Box style={styles.document}>
                    {item?.icon && (
                      <Box style={styles.icon}>
                        {item.showDot ? <Box style={styles.redDot} /> : null}
                        <CircleIconWrapper
                          width={wp(25)}
                          icon={item.icon}
                          backgroundColor={
                            applyDiamondCheck
                              ? `${colorMode}.pantoneGreen`
                              : `${colorMode}.secondaryLightGrey`
                          }
                        />
                      </Box>
                    )}
                    <Box style={styles.textContainer}>
                      <Text
                        color={
                          applyDiamondCheck
                            ? titleColor ?? `${colorMode}.balanceText`
                            : `${colorMode}.secondaryLightGrey`
                        }
                        allowFontScaling={allowFontScaling || !!item.expandDescription}
                        fontSize={14}
                        medium
                        style={styles.title}
                      >
                        {item.title}
                      </Text>
                      {item.description && (
                        <Text
                          style={styles.content}
                          fontSize={12}
                          allowFontScaling={allowFontScaling || !!item.expandDescription}
                          numberOfLines={allowFontScaling || item.expandDescription ? undefined : 2}
                          color={
                            applyDiamondCheck ? subtitleColor : `${colorMode}.secondaryLightGrey`
                          }
                        >
                          {item.description}
                        </Text>
                      )}
                    </Box>
                  </Box>
                  <Box style={styles.rightIcon}>
                    {item.rightIcon ? (
                      <TouchableOpacity
                        onPress={item.onRightPress}
                        testID={`btn_right_${item.title}`}
                      >
                        <Box>{item.rightIcon}</Box>
                      </TouchableOpacity>
                    ) : (
                      <Box>{isDarkMode ? <WhiteRightArrowIcon /> : <RightArrowIcon />}</Box>
                    )}
                  </Box>
                </Box>
              </TouchableOpacity>
              {index < items.length - 1 && (
                <View
                  style={{
                    height: 1,
                    backgroundColor: isDarkMode ? Colors.primaryCream : Colors.GreenishGrey,
                    marginVertical: 20,
                    opacity: 0.1,
                  }}
                />
              )}
            </React.Fragment>
          );
        })}
      </Box>
    </>
  );
};

export default SettingCard;

const styles = StyleSheet.create({
  Wrapper: {
    width: windowWidth * 0.89,
    marginBottom: wp(18),
    borderRadius: 15,
    padding: wp(21),
    alignSelf: 'center',
  },
  header: {
    marginTop: hp(10),
    marginBottom: hp(20),
  },
  Container: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  content: {
    flexWrap: 'wrap',
    fontSize: 12,
    marginTop: 4,
    width: '95%',
  },
  document: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    flex: 1,
  },
  textContainer: {
    flex: 1,
  },
  title: {
    marginBottom: 1,
  },
  icon: {
    marginTop: hp(10),
    marginRight: wp(6),
  },
  rightIcon: {
    justifyContent: 'center',
    alignItems: 'flex-end',
  },
  redDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: 'red',
    position: 'absolute',
    top: 0,
    right: 0,
    borderWidth: 1,
    zIndex: 1,
    borderColor: 'white',
  },
});
