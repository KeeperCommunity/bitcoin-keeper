#import "KeeperAssistedTestnetMobileKeyStore.h"

#if defined(KEEPER_ASSISTED_TESTNET) && KEEPER_ASSISTED_TESTNET

#import <Security/Security.h>
#include <string.h>

static NSString *const MobileKeyService = @"io.hexawallet.keeper.assistedtestnet.mobile-key.v1";
static NSString *const StorageUnavailable = @"MOBILE_KEY_STORAGE_UNAVAILABLE";
static NSString *const Conflict = @"MOBILE_KEY_CONFLICT";

enum {
  SeedLength = 32,
  DigestLength = 32,
  Version = 1,
  UnboundLength = 1 + SeedLength,
  BoundLength = UnboundLength + DigestLength,
};

@interface KeeperAssistedMobileKeyLock : NSObject
@end

@implementation KeeperAssistedMobileKeyLock
@end

static int HexDigit(unichar character)
{
  if (character >= '0' && character <= '9') return character - '0';
  if (character >= 'a' && character <= 'f') return character - 'a' + 10;
  return -1;
}

static BOOL DecodeDigest(NSString *value, uint8_t digest[DigestLength])
{
  if (![value isKindOfClass:NSString.class] || value.length != DigestLength * 2) return NO;
  for (NSUInteger index = 0; index < DigestLength; index++) {
    int high = HexDigit([value characterAtIndex:index * 2]);
    int low = HexDigit([value characterAtIndex:index * 2 + 1]);
    if (high < 0 || low < 0) return NO;
    digest[index] = (uint8_t)((high << 4) | low);
  }
  return YES;
}

static void Clear(NSMutableData *data)
{
  volatile uint8_t *bytes = data.mutableBytes;
  for (NSUInteger index = 0; index < data.length; index++) bytes[index] = 0;
}

static BOOL SameSeed(NSData *record, NSData *seed)
{
  const uint8_t *actual = (const uint8_t *)record.bytes + 1;
  const uint8_t *expected = seed.bytes;
  uint8_t difference = 0;
  for (NSUInteger index = 0; index < SeedLength; index++) difference |= actual[index] ^ expected[index];
  return difference == 0;
}

static NSMutableDictionary *SeedQuery(NSString *scope)
{
  return [@{
    (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService: MobileKeyService,
    (__bridge id)kSecAttrAccount: scope,
    (__bridge id)kSecAttrSynchronizable: @NO,
  } mutableCopy];
}

static OSStatus ReadRecord(NSString *scope, NSMutableData **record)
{
  NSMutableDictionary *query = SeedQuery(scope);
  query[(__bridge id)kSecAttrSynchronizable] = (__bridge id)kSecAttrSynchronizableAny;
  query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitAll;
  query[(__bridge id)kSecReturnData] = @YES;
  query[(__bridge id)kSecReturnAttributes] = @YES;
  CFTypeRef result = NULL;
  OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
  id matches = CFBridgingRelease(result);
  if (status != errSecSuccess) return status;
  if (![matches isKindOfClass:NSArray.class] || [matches count] != 1) return errSecDecode;

  id item = [matches firstObject];
  if (![item isKindOfClass:NSDictionary.class]) return errSecDecode;
  NSData *data = item[(__bridge id)kSecValueData];
  id sync = item[(__bridge id)kSecAttrSynchronizable];
  if (![item[(__bridge id)kSecAttrAccessible] isEqual:(__bridge id)kSecAttrAccessibleWhenUnlockedThisDeviceOnly] ||
      (sync != nil && ![sync isEqual:@NO]) ||
      ![data isKindOfClass:NSData.class] ||
      (data.length != UnboundLength && data.length != BoundLength) ||
      ((const uint8_t *)data.bytes)[0] != Version) return errSecDecode;

  *record = [data mutableCopy];
  return errSecSuccess;
}

static OSStatus AddRecord(NSString *scope, NSData *record)
{
  NSMutableDictionary *item = SeedQuery(scope);
  item[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleWhenUnlockedThisDeviceOnly;
  item[(__bridge id)kSecValueData] = record;
  return SecItemAdd((__bridge CFDictionaryRef)item, NULL);
}

static OSStatus UpdateRecord(NSString *scope, NSData *record)
{
  NSDictionary *values = @{(__bridge id)kSecValueData: record};
  return SecItemUpdate((__bridge CFDictionaryRef)SeedQuery(scope), (__bridge CFDictionaryRef)values);
}

static NSString *ResolveLocked(KeeperAssistedMobileKeyOperation operation,
                               NSString *scope,
                               const uint8_t binding[DigestLength],
                               NSData *backupSeed,
                               NSString **errorCode)
{
  NSMutableData *stored = nil;
  NSMutableData *candidate = nil;
  NSMutableData *readback = nil;
  @try {
    *errorCode = StorageUnavailable;
    OSStatus status = ReadRecord(scope, &stored);
    if (status == errSecItemNotFound) {
      if (operation != KeeperAssistedMobileKeyPrepare && operation != KeeperAssistedMobileKeyRestore) {
        *errorCode = @"MOBILE_KEY_MISSING";
        return nil;
      }

      candidate = [NSMutableData dataWithLength:operation == KeeperAssistedMobileKeyRestore ? BoundLength : UnboundLength];
      uint8_t *bytes = candidate.mutableBytes;
      bytes[0] = Version;
      if (operation == KeeperAssistedMobileKeyRestore) {
        memcpy(bytes + 1, backupSeed.bytes, SeedLength);
        memcpy(bytes + UnboundLength, binding, DigestLength);
      } else if (SecRandomCopyBytes(kSecRandomDefault, SeedLength, bytes + 1) != errSecSuccess) {
        return nil;
      }

      OSStatus writeStatus = AddRecord(scope, candidate);
      if (writeStatus != errSecSuccess && writeStatus != errSecDuplicateItem) return nil;
      status = ReadRecord(scope, &stored);
      if (writeStatus == errSecSuccess && ![stored isEqualToData:candidate]) return nil;
      Clear(candidate);
      candidate = nil;
    }
    if (status != errSecSuccess) return nil;

    if (operation == KeeperAssistedMobileKeyRestore && !SameSeed(stored, backupSeed)) {
      *errorCode = Conflict;
      return nil;
    }

    if (operation != KeeperAssistedMobileKeyPrepare) {
      if (stored.length == BoundLength) {
        const uint8_t *bytes = stored.bytes;
        if (memcmp(bytes + UnboundLength, binding, DigestLength) != 0) {
          *errorCode = Conflict;
          return nil;
        }
      } else if (operation != KeeperAssistedMobileKeyRead) {
        if (operation == KeeperAssistedMobileKeyReadBound) {
          *errorCode = Conflict;
          return nil;
        }
        // The app-scoped Keychain item holds one data value; a binding is never
        // written separately from the exact seed it names.
        candidate = [stored mutableCopy];
        [candidate appendBytes:binding length:DigestLength];
        if (UpdateRecord(scope, candidate) != errSecSuccess ||
            ReadRecord(scope, &readback) != errSecSuccess ||
            ![readback isEqualToData:candidate]) return nil;
      }
    }

    NSMutableData *seed = [NSMutableData dataWithBytes:(const uint8_t *)stored.bytes + 1 length:SeedLength];
    NSString *encoded = [seed base64EncodedStringWithOptions:0];
    Clear(seed);
    *errorCode = nil;
    return encoded;
  } @finally {
    Clear(stored);
    Clear(candidate);
    Clear(readback);
  }
}

NSString *KeeperAssistedResolveMobileSeed(KeeperAssistedMobileKeyOperation operation,
                                          NSString *scope,
                                          NSString *binding,
                                          NSString *backupSeed,
                                          NSString **errorCode)
{
  uint8_t digest[DigestLength];
  if (!DecodeDigest(scope, digest)) {
    *errorCode = @"MOBILE_KEY_INVALID_SCOPE";
    return nil;
  }
  if (operation != KeeperAssistedMobileKeyPrepare && !DecodeDigest(binding, digest)) {
    *errorCode = @"MOBILE_KEY_INVALID_BINDING";
    return nil;
  }

  NSMutableData *backup = nil;
  if (operation == KeeperAssistedMobileKeyRestore) {
    if ([backupSeed isKindOfClass:NSString.class] && backupSeed.length == 44) {
      backup = [[NSMutableData alloc] initWithBase64EncodedString:backupSeed options:0];
    }
    if (backup.length != SeedLength || ![[backup base64EncodedStringWithOptions:0] isEqualToString:backupSeed]) {
      Clear(backup);
      *errorCode = @"MOBILE_KEY_INVALID_SEED";
      return nil;
    }
  }

  @try {
    // RN may recreate a bridge. Both bridges still share this process lock.
    @synchronized (KeeperAssistedMobileKeyLock.class) {
      return ResolveLocked(operation, scope, digest, backup, errorCode);
    }
  } @finally {
    Clear(backup);
  }
}

#endif
