#import <Foundation/Foundation.h>

typedef NS_ENUM(NSUInteger, KeeperAssistedMobileKeyOperation) {
  KeeperAssistedMobileKeyPrepare,
  KeeperAssistedMobileKeyRead,
  KeeperAssistedMobileKeyBind,
  KeeperAssistedMobileKeyReadBound,
  KeeperAssistedMobileKeyRestore,
};

NSString *KeeperAssistedResolveMobileSeed(KeeperAssistedMobileKeyOperation operation,
                                          NSString *scope,
                                          NSString *binding,
                                          NSString *backupSeed,
                                          NSString **errorCode);
