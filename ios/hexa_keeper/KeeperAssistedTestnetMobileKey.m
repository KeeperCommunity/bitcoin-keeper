#if defined(KEEPER_ASSISTED_TESTNET) && KEEPER_ASSISTED_TESTNET

#import <React/RCTBridgeModule.h>
#import <Security/Security.h>
#import "KeeperAssistedTestnetMobileKeyStore.h"

static BOOL IsAssistedTestnetBundle(void)
{
  NSBundle *bundle = NSBundle.mainBundle;
  return [bundle.bundleIdentifier isEqualToString:@"io.hexawallet.keeper.assistedtestnet"] &&
      [[bundle objectForInfoDictionaryKey:@"KeeperAssistedTestnet"] isEqual:@YES];
}

@interface KeeperAssistedTestnetMobileKey : NSObject <RCTBridgeModule>
@end

@implementation KeeperAssistedTestnetMobileKey

RCT_EXPORT_MODULE(KeeperAssistedTestnetMobileKey);

- (NSDictionary *)constantsToExport
{
  id digest = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"KeeperAssistedProvisionSHA256"];
  return @{ @"provisionSha256": IsAssistedTestnetBundle() && [digest isKindOfClass:[NSString class]] ? digest : @"" };
}

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (void)resolveOperation:(KeeperAssistedMobileKeyOperation)operation
                   scope:(NSString *)scope
                 binding:(NSString *)binding
              backupSeed:(NSString *)backupSeed
                resolver:(RCTPromiseResolveBlock)resolve
                rejecter:(RCTPromiseRejectBlock)reject
{
  if (!IsAssistedTestnetBundle()) {
    reject(@"ASSISTED_TESTNET_ONLY", @"Mobile Key requires the isolated Keeper Testnet build", nil);
    return;
  }

  NSString *errorCode = nil;
  NSString *seed = KeeperAssistedResolveMobileSeed(operation, scope, binding, backupSeed, &errorCode);
  if (seed == nil) {
    reject(errorCode, @"Mobile Key secure storage could not complete the operation", nil);
    return;
  }
  resolve(seed);
}

RCT_EXPORT_METHOD(prepareSeedBase64:(NSString *)scope
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  [self resolveOperation:KeeperAssistedMobileKeyPrepare scope:scope binding:nil backupSeed:nil resolver:resolve rejecter:reject];
}

RCT_EXPORT_METHOD(readSeedBase64:(NSString *)scope
                  binding:(NSString *)binding
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  [self resolveOperation:KeeperAssistedMobileKeyRead scope:scope binding:binding backupSeed:nil resolver:resolve rejecter:reject];
}

RCT_EXPORT_METHOD(bindSeedBase64:(NSString *)scope
                  binding:(NSString *)binding
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  [self resolveOperation:KeeperAssistedMobileKeyBind scope:scope binding:binding backupSeed:nil resolver:resolve rejecter:reject];
}

RCT_EXPORT_METHOD(readBoundSeedBase64:(NSString *)scope
                  binding:(NSString *)binding
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  [self resolveOperation:KeeperAssistedMobileKeyReadBound scope:scope binding:binding backupSeed:nil resolver:resolve rejecter:reject];
}

RCT_EXPORT_METHOD(restoreSeedBase64:(NSString *)scope
                  binding:(NSString *)binding
                  seed:(NSString *)seed
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  [self resolveOperation:KeeperAssistedMobileKeyRestore scope:scope binding:binding backupSeed:seed resolver:resolve rejecter:reject];
}

RCT_EXPORT_METHOD(backupRandomBase64:(NSNumber *)length
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  if (!IsAssistedTestnetBundle()) {
    reject(@"ASSISTED_TESTNET_ONLY", @"Mobile Key requires the isolated Keeper Testnet build", nil);
    return;
  }
  if (![length isKindOfClass:NSNumber.class] || CFGetTypeID((__bridge CFTypeRef)length) == CFBooleanGetTypeID() ||
      (length.doubleValue != 12 && length.doubleValue != 16)) {
    reject(@"MOBILE_KEY_INVALID_RANDOM_LENGTH", @"Mobile Key backup randomness requires 12 or 16 bytes", nil);
    return;
  }

  NSMutableData *random = [NSMutableData dataWithLength:length.unsignedIntegerValue];
  OSStatus status = SecRandomCopyBytes(kSecRandomDefault, random.length, random.mutableBytes);
  NSString *encoded = status == errSecSuccess ? [random base64EncodedStringWithOptions:0] : nil;
  volatile uint8_t *bytes = random.mutableBytes;
  for (NSUInteger index = 0; index < random.length; index++) bytes[index] = 0;
  if (encoded == nil) {
    reject(@"MOBILE_KEY_STORAGE_UNAVAILABLE", @"Mobile Key backup randomness is unavailable", nil);
    return;
  }
  resolve(encoded);
}

@end

#endif
