#import <Foundation/Foundation.h>
#import <Security/Security.h>
#import "KeeperAssistedTestnetMobileKeyStore.h"

static NSMutableDictionary<NSString *, NSDictionary *> *items;
static NSUInteger writes;
static BOOL readDenied;
static NSDictionary *concurrentItem;

static void Check(BOOL passed, NSString *scenario)
{
  if (passed) return;
  fprintf(stderr, "Failed: %s\n", scenario.UTF8String);
  exit(1);
}

static NSString *Account(NSDictionary *query)
{
  Check([query[(__bridge id)kSecClass] isEqual:(__bridge id)kSecClassGenericPassword], @"record class");
  Check([query[(__bridge id)kSecAttrService] isEqual:@"io.hexawallet.keeper.assistedtestnet.mobile-key.v1"], @"dedicated testnet service");
  return query[(__bridge id)kSecAttrAccount];
}

OSStatus KeeperHostSecItemCopyMatching(CFDictionaryRef queryRef, CFTypeRef *result)
{
  NSDictionary *query = (__bridge NSDictionary *)queryRef;
  NSString *account = Account(query);
  Check([query[(__bridge id)kSecAttrSynchronizable] isEqual:(__bridge id)kSecAttrSynchronizableAny], @"detect unexpected synchronizable items");
  Check([query[(__bridge id)kSecMatchLimit] isEqual:(__bridge id)kSecMatchLimitAll], @"request all matches");
  Check([query[(__bridge id)kSecReturnData] isEqual:@YES] && [query[(__bridge id)kSecReturnAttributes] isEqual:@YES], @"request data and protection attributes");
  if (readDenied) return errSecInteractionNotAllowed;
  NSDictionary *item = items[account];
  if (item == nil) return errSecItemNotFound;
  *result = CFBridgingRetain(@[item]);
  return errSecSuccess;
}

OSStatus KeeperHostSecItemAdd(CFDictionaryRef itemRef, CFTypeRef *result)
{
  Check(result == NULL, @"add does not duplicate data in the returned result");
  NSDictionary *item = (__bridge NSDictionary *)itemRef;
  NSString *account = Account(item);
  Check([item[(__bridge id)kSecAttrSynchronizable] isEqual:@NO], @"new records prohibit iCloud synchronization");
  Check([item[(__bridge id)kSecAttrAccessible] isEqual:(__bridge id)kSecAttrAccessibleWhenUnlockedThisDeviceOnly], @"new records are accessible unlocked on this device only");
  if (concurrentItem != nil) {
    items[account] = concurrentItem;
    concurrentItem = nil;
  }
  if (items[account] != nil) return errSecDuplicateItem;
  NSMutableDictionary *copy = [item mutableCopy];
  copy[(__bridge id)kSecValueData] = [item[(__bridge id)kSecValueData] copy];
  items[account] = copy;
  writes++;
  return errSecSuccess;
}

OSStatus KeeperHostSecItemUpdate(CFDictionaryRef queryRef, CFDictionaryRef changesRef)
{
  NSDictionary *query = (__bridge NSDictionary *)queryRef;
  NSDictionary *changes = (__bridge NSDictionary *)changesRef;
  NSString *account = Account(query);
  Check([query[(__bridge id)kSecAttrSynchronizable] isEqual:@NO], @"update cannot target synchronizable records");
  Check(changes.count == 1 && changes[(__bridge id)kSecValueData] != nil, @"update writes the seed and binding together");
  NSMutableDictionary *item = [items[account] mutableCopy];
  if (item == nil) return errSecItemNotFound;
  item[(__bridge id)kSecValueData] = [changes[(__bridge id)kSecValueData] copy];
  items[account] = item;
  writes++;
  return errSecSuccess;
}

static NSString *Hex(unichar digit)
{
  return [@"" stringByPaddingToLength:64 withString:[NSString stringWithFormat:@"%C", digit] startingAtIndex:0];
}

static NSString *Resolve(KeeperAssistedMobileKeyOperation operation, NSString *scope,
                         NSString *binding, NSString *seed, NSString *expectedError)
{
  NSString *error = nil;
  NSString *response = KeeperAssistedResolveMobileSeed(operation, scope, binding, seed, &error);
  if (expectedError != nil) {
    Check(response == nil && [error isEqual:expectedError], expectedError);
  } else {
    Check(response.length == 44 && error == nil, @"canonical seed response");
  }
  return response;
}

int main(void)
{
  @autoreleasepool {
    items = [NSMutableDictionary dictionary];
    NSString *original = Hex('1');
    NSString *restored = Hex('2');
    NSString *other = Hex('3');
    NSString *policy = Hex('a');
    NSString *wrongPolicy = Hex('b');

    Resolve(KeeperAssistedMobileKeyRead, original, policy, nil, @"MOBILE_KEY_MISSING");
    Resolve(KeeperAssistedMobileKeyBind, original, policy, nil, @"MOBILE_KEY_MISSING");
    Resolve(KeeperAssistedMobileKeyPrepare, Hex('A'), nil, nil, @"MOBILE_KEY_INVALID_SCOPE");
    Resolve(KeeperAssistedMobileKeyRestore, original, Hex('G'), nil, @"MOBILE_KEY_INVALID_BINDING");
    Resolve(KeeperAssistedMobileKeyRestore, original, policy, @"bad-encoding", @"MOBILE_KEY_INVALID_SEED");
    Check(writes == 0, @"missing and malformed requests leave storage empty");

    NSString *seed = Resolve(KeeperAssistedMobileKeyPrepare, original, nil, nil, nil);
    Check([Resolve(KeeperAssistedMobileKeyRead, original, policy, nil, nil) isEqual:seed], @"native RNG seed survives readback");
    Resolve(KeeperAssistedMobileKeyReadBound, original, policy, nil, @"MOBILE_KEY_CONFLICT");
    Check([Resolve(KeeperAssistedMobileKeyBind, original, policy, nil, nil) isEqual:seed], @"policy binding preserves seed");
    Check([Resolve(KeeperAssistedMobileKeyBind, original, policy, nil, nil) isEqual:seed], @"binding retry is idempotent");
    Check([Resolve(KeeperAssistedMobileKeyReadBound, original, policy, nil, nil) isEqual:seed], @"bound read returns same seed");
    Resolve(KeeperAssistedMobileKeyBind, original, wrongPolicy, nil, @"MOBILE_KEY_CONFLICT");
    Resolve(KeeperAssistedMobileKeyRead, original, wrongPolicy, nil, @"MOBILE_KEY_CONFLICT");
    Resolve(KeeperAssistedMobileKeyReadBound, original, wrongPolicy, nil, @"MOBILE_KEY_CONFLICT");
    Check(writes == 2, @"only initial preparation and binding write the record");

    Check([Resolve(KeeperAssistedMobileKeyRestore, restored, policy, seed, nil) isEqual:seed], @"empty scope installs identical backup seed and binding");
    Check([Resolve(KeeperAssistedMobileKeyRestore, restored, policy, seed, nil) isEqual:seed], @"identical restore retry");
    Resolve(KeeperAssistedMobileKeyRestore, restored, wrongPolicy, seed, @"MOBILE_KEY_CONFLICT");
    Check([Resolve(KeeperAssistedMobileKeyReadBound, restored, policy, nil, nil) isEqual:seed], @"restored key and policy survive reread");
    Check(writes == 3, @"restore retries and mismatches never write");

    NSString *differentSeed = Resolve(KeeperAssistedMobileKeyPrepare, other, nil, nil, nil);
    Check(![differentSeed isEqual:seed], @"separate account receives independent randomness");
    Resolve(KeeperAssistedMobileKeyRestore, restored, policy, differentSeed, @"MOBILE_KEY_CONFLICT");
    Resolve(KeeperAssistedMobileKeyRestore, other, policy, seed, @"MOBILE_KEY_CONFLICT");
    Check([Resolve(KeeperAssistedMobileKeyRestore, other, policy, differentSeed, nil) isEqual:differentSeed], @"matching unbound record can be restored and bound");

    NSString *race = Hex('4');
    concurrentItem = items[original];
    Check([Resolve(KeeperAssistedMobileKeyPrepare, race, nil, nil, nil) isEqual:seed], @"duplicate SecItemAdd reads the winner's seed");
    concurrentItem = items[original];
    Resolve(KeeperAssistedMobileKeyRestore, Hex('5'), policy, differentSeed, @"MOBILE_KEY_CONFLICT");

    NSMutableDictionary *corrupt = [items[original] mutableCopy];
    corrupt[(__bridge id)kSecValueData] = [NSMutableData dataWithLength:20];
    items[Hex('6')] = corrupt;
    NSMutableDictionary *synced = [items[original] mutableCopy];
    synced[(__bridge id)kSecAttrSynchronizable] = @YES;
    items[Hex('7')] = synced;
    NSMutableDictionary *migratable = [items[original] mutableCopy];
    migratable[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleWhenUnlocked;
    items[Hex('8')] = migratable;
    NSUInteger beforeFailures = writes;
    Resolve(KeeperAssistedMobileKeyPrepare, Hex('6'), nil, nil, @"MOBILE_KEY_STORAGE_UNAVAILABLE");
    Resolve(KeeperAssistedMobileKeyRestore, Hex('7'), policy, seed, @"MOBILE_KEY_STORAGE_UNAVAILABLE");
    Resolve(KeeperAssistedMobileKeyBind, Hex('8'), policy, nil, @"MOBILE_KEY_STORAGE_UNAVAILABLE");
    readDenied = YES;
    Resolve(KeeperAssistedMobileKeyPrepare, Hex('9'), nil, nil, @"MOBILE_KEY_STORAGE_UNAVAILABLE");
    readDenied = NO;
    Check(writes == beforeFailures, @"corrupt, synchronized, migratable and locked records remain unchanged");

    NSString *parallel = Hex('d');
    dispatch_apply(12, dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^(__unused size_t index) {
      @autoreleasepool {
        NSString *loaded = Resolve(KeeperAssistedMobileKeyPrepare, parallel, nil, nil, nil);
        Check([loaded isEqual:Resolve(KeeperAssistedMobileKeyRead, parallel, policy, nil, nil)], @"parallel preparation agrees with readback");
      }
    });
    Check(writes == beforeFailures + 1, @"parallel preparation performs one storage write");
    puts("Passed iOS host Mobile Key lifecycle with real Security.framework randomness and an isolated SecItem test adapter");
  }
  return 0;
}
