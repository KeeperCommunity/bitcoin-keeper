package com.hexa_keeper

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Base64
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager
import io.hexawallet.keeper.BuildConfig
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

class KeeperAssistedTestnetMobileKeyPackage : ReactPackage {
    override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
        listOf(KeeperAssistedTestnetMobileKeyModule(context))

    override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> =
        emptyList()
}

class KeeperAssistedTestnetMobileKeyModule(
    private val context: ReactApplicationContext
) : ReactContextBaseJavaModule(context) {
    override fun getName() = "KeeperAssistedTestnetMobileKey"
    override fun getConstants(): Map<String, Any> =
        mapOf("provisionSha256" to BuildConfig.KEEPER_ASSISTED_PROVISION_SHA256)

    @ReactMethod
    fun prepareSeedBase64(scope: String, promise: Promise) =
        resolveSeed(scope, promise) { prepare() }

    @ReactMethod
    fun readSeedBase64(scope: String, binding: String, promise: Promise) =
        resolveSeed(scope, promise) { readExisting(binding) }

    @ReactMethod
    fun bindSeedBase64(scope: String, binding: String, promise: Promise) =
        resolveSeed(scope, promise) { bind(binding) }

    @ReactMethod
    fun readBoundSeedBase64(scope: String, binding: String, promise: Promise) =
        resolveSeed(scope, promise) { readBound(binding) }

    @ReactMethod
    fun restoreSeedBase64(scope: String, binding: String, seed: String, promise: Promise) =
        resolveSeed(scope, promise) {
            require(seed.length == 44)
            val decoded = Base64.decode(seed, Base64.NO_WRAP)
            try {
                require(decoded.size == ASSISTED_TESTNET_SEED_LENGTH)
                require(Base64.encodeToString(decoded, Base64.NO_WRAP) == seed)
                restore(binding, decoded)
            } finally {
                decoded.fill(0)
            }
        }

    @ReactMethod
    fun backupRandomBase64(length: Double, promise: Promise) = resolveBytes(promise) {
        // React Native's integer conversion truncates fractional JavaScript numbers.
        require(length == 12.0 || length == 16.0)
        val random = ByteArray(length.toInt())
        try {
            SecureRandom().nextBytes(random)
            random
        } catch (error: Exception) {
            random.fill(0)
            throw error
        }
    }

    private fun resolveSeed(
        scope: String,
        promise: Promise,
        operation: AssistedTestnetMobileKeyStore.() -> ByteArray
    ) = resolveBytes(promise) {
        val files = AssistedTestnetMobileKeyFiles(context.noBackupFilesDir, scope)
        val file = AtomicFile(files.recordFile)
        val records = object : AssistedTestnetMobileKeyRecords {
            override fun read(): ByteArray = file.openRead().use {
                AssistedTestnetMobileKeyRecord.readBounded(it)
            }

            override fun writeDurably(record: ByteArray) {
                val stream = file.startWrite()
                try {
                    stream.write(record)
                    stream.fd.sync()
                    file.finishWrite(stream)
                } catch (error: Exception) {
                    file.failWrite(stream)
                    throw error
                }
            }
        }
        val keyAlias = "$ASSISTED_TESTNET_APP_ID.mobile-key.v1.$scope"
        AssistedTestnetMobileKeyStore(files, records, AndroidEncryptionKeys(keyAlias)).operation()
    }

    private fun resolveBytes(promise: Promise, operation: () -> ByteArray) {
        if (!BuildConfig.IS_ASSISTED_TESTNET || context.packageName != ASSISTED_TESTNET_APP_ID) {
            promise.reject("ASSISTED_TESTNET_ONLY", "Mobile Key requires the isolated testnet app")
            return
        }
        try {
            val bytes = operation()
            val encoded = try {
                Base64.encodeToString(bytes, Base64.NO_WRAP)
            } finally {
                bytes.fill(0)
            }
            promise.resolve(encoded)
        } catch (_: Exception) {
            promise.reject("MOBILE_KEY_STORAGE_UNAVAILABLE", "Mobile Key secure storage is unavailable")
        }
    }

    private class AndroidEncryptionKeys(private val alias: String) :
        AssistedTestnetMobileKeyEncryptionKeys {
        // Initialize only under the store's process and file locks.
        private val keyStore by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

        override fun read(): SecretKey? {
            val key = keyStore.getKey(alias, null) ?: return null
            return key as? SecretKey ?: throw IllegalStateException("Mobile Key encryption key is invalid")
        }

        override fun containsAlias(): Boolean = keyStore.containsAlias(alias)

        override fun create(): SecretKey {
            val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            generator.init(
                KeyGenParameterSpec.Builder(
                    alias,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setRandomizedEncryptionRequired(true)
                    .setUserAuthenticationRequired(false)
                    .setKeySize(256)
                    .build()
            )
            return generator.generateKey()
        }
    }
}
