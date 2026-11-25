package com.hexa_keeper

import java.io.File
import java.io.InputStream
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal const val ASSISTED_TESTNET_APP_ID = "io.hexawallet.keeper.assistedtestnet"
internal const val ASSISTED_TESTNET_SEED_LENGTH = 32
internal val ASSISTED_TESTNET_KEY_DIGEST = Regex("[0-9a-f]{64}")

internal class AssistedTestnetMobileKeyFiles(directory: File, val scope: String) {
    init {
        require(ASSISTED_TESTNET_KEY_DIGEST.matches(scope))
        check(directory.isDirectory)
    }

    val recordFile = File(directory, "keeper-assisted-testnet-mobile-key-v1-$scope.bin")
    private val lockFile = File(directory, "keeper-assisted-testnet-mobile-key-v1-$scope.lock")

    fun hasRecord(): Boolean = recordFile.exists() ||
        File(recordFile.path + ".bak").exists() || File(recordFile.path + ".new").exists()

    fun <T> withLock(block: () -> T): T = synchronized(processLock) {
        // AtomicFile itself does not serialize simultaneous readers and writers.
        RandomAccessFile(lockFile, "rw").use { file ->
            file.channel.lock().use { block() }
        }
    }

    private companion object {
        val processLock = Any()
    }
}

internal interface AssistedTestnetMobileKeyRecords {
    fun read(): ByteArray
    fun writeDurably(record: ByteArray)
}

internal interface AssistedTestnetMobileKeyEncryptionKeys {
    fun read(): SecretKey?
    fun containsAlias(): Boolean
    fun create(): SecretKey
}

internal class AssistedTestnetMobileKeyStore(
    private val files: AssistedTestnetMobileKeyFiles,
    private val records: AssistedTestnetMobileKeyRecords,
    private val keys: AssistedTestnetMobileKeyEncryptionKeys,
    private val fillRandom: (ByteArray) -> Unit = { SecureRandom().nextBytes(it) }
) {
    /** The caller owns each returned seed buffer and must clear it after use. */
    fun prepare(): ByteArray = files.withLock {
        val key = existingEncryptionKey()
        if (key != null) {
            read(key).seed
        } else {
            val seed = ByteArray(ASSISTED_TESTNET_SEED_LENGTH)
            try {
                fillRandom(seed)
                writeAndReadback(keys.create(), seed, null)
            } finally {
                seed.fill(0)
            }
        }
    }

    fun readExisting(binding: String): ByteArray = files.withLock {
        require(ASSISTED_TESTNET_KEY_DIGEST.matches(binding))
        val stored = read(requireExistingEncryptionKey())
        if (stored.binding != null && stored.binding != binding) {
            stored.seed.fill(0)
            throw IllegalStateException("Mobile Key binding differs")
        }
        stored.seed
    }

    fun bind(binding: String): ByteArray = files.withLock {
        require(ASSISTED_TESTNET_KEY_DIGEST.matches(binding))
        val key = requireExistingEncryptionKey()
        val stored = read(key)
        try {
            check(stored.binding == null || stored.binding == binding)
            if (stored.binding == binding) stored.seed.copyOf()
            else writeAndReadback(key, stored.seed, binding)
        } finally {
            stored.seed.fill(0)
        }
    }

    fun readBound(binding: String): ByteArray = files.withLock {
        require(ASSISTED_TESTNET_KEY_DIGEST.matches(binding))
        val stored = read(requireExistingEncryptionKey())
        if (stored.binding != binding) {
            stored.seed.fill(0)
            throw IllegalStateException("Mobile Key binding differs")
        }
        stored.seed
    }

    fun restore(binding: String, recoveredSeed: ByteArray): ByteArray = files.withLock {
        require(ASSISTED_TESTNET_KEY_DIGEST.matches(binding))
        require(recoveredSeed.size == ASSISTED_TESTNET_SEED_LENGTH)
        val key = existingEncryptionKey()
        if (key == null) {
            writeAndReadback(keys.create(), recoveredSeed, binding)
        } else {
            val stored = read(key)
            try {
                check(MessageDigest.isEqual(stored.seed, recoveredSeed))
                check(stored.binding == null || stored.binding == binding)
                if (stored.binding == binding) stored.seed.copyOf()
                else writeAndReadback(key, stored.seed, binding)
            } finally {
                stored.seed.fill(0)
            }
        }
    }

    private fun existingEncryptionKey(): SecretKey? {
        val hasRecord = files.hasRecord()
        val key = keys.read()
        // An orphan alias can mean a crash before durable storage. A missing
        // alias, orphan record, or inaccessible key never permits a replacement.
        check(hasRecord == (key != null) && (key != null || !keys.containsAlias()))
        return key
    }

    private fun requireExistingEncryptionKey(): SecretKey = checkNotNull(existingEncryptionKey())

    private fun read(key: SecretKey): AssistedTestnetMobileKeyRecord.Value =
        AssistedTestnetMobileKeyRecord.decrypt(records.read(), key, files.scope)

    private fun writeAndReadback(key: SecretKey, seed: ByteArray, binding: String?): ByteArray {
        records.writeDurably(AssistedTestnetMobileKeyRecord.encrypt(seed, binding, key, files.scope))
        val readback = read(key)
        if (readback.binding != binding || !MessageDigest.isEqual(seed, readback.seed)) {
            readback.seed.fill(0)
            throw IllegalStateException("Mobile Key readback differs")
        }
        return readback.seed
    }
}

internal object AssistedTestnetMobileKeyRecord {
    data class Value(val seed: ByteArray, val binding: String?)

    private const val BINDING_LENGTH = 64
    private const val IV_LENGTH = 12
    private const val TAG_LENGTH = 16
    private const val VERSION: Byte = 1
    private const val PAYLOAD_LENGTH = 1 + ASSISTED_TESTNET_SEED_LENGTH + BINDING_LENGTH
    private const val RECORD_LENGTH = 1 + IV_LENGTH + PAYLOAD_LENGTH + TAG_LENGTH

    fun readBounded(input: InputStream): ByteArray {
        val record = ByteArray(RECORD_LENGTH)
        var offset = 0
        while (offset < record.size) {
            val count = input.read(record, offset, record.size - offset)
            check(count > 0)
            offset += count
        }
        check(input.read() == -1)
        return record
    }

    fun encrypt(seed: ByteArray, binding: String?, key: SecretKey, scope: String): ByteArray {
        require(seed.size == ASSISTED_TESTNET_SEED_LENGTH)
        require(binding == null || ASSISTED_TESTNET_KEY_DIGEST.matches(binding))
        val plaintext = ByteArray(PAYLOAD_LENGTH)
        try {
            seed.copyInto(plaintext, 1)
            if (binding != null) {
                plaintext[0] = 1
                binding.toByteArray(Charsets.US_ASCII)
                    .copyInto(plaintext, 1 + ASSISTED_TESTNET_SEED_LENGTH)
            }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key)
            cipher.updateAAD(aad(scope))
            val iv = cipher.iv
            check(iv.size == IV_LENGTH)
            return byteArrayOf(VERSION) + iv + cipher.doFinal(plaintext)
        } finally {
            plaintext.fill(0)
        }
    }

    fun decrypt(record: ByteArray, key: SecretKey, scope: String): Value {
        check(record.size == RECORD_LENGTH && record[0] == VERSION)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(
            Cipher.DECRYPT_MODE,
            key,
            GCMParameterSpec(TAG_LENGTH * 8, record.copyOfRange(1, 1 + IV_LENGTH))
        )
        cipher.updateAAD(aad(scope))
        val plaintext = cipher.doFinal(record, 1 + IV_LENGTH, record.size - 1 - IV_LENGTH)
        try {
            check(plaintext.size == PAYLOAD_LENGTH)
            val bindingOffset = 1 + ASSISTED_TESTNET_SEED_LENGTH
            val binding = when (plaintext[0]) {
                0.toByte() -> {
                    check((bindingOffset until plaintext.size).all { plaintext[it] == 0.toByte() })
                    null
                }
                1.toByte() -> String(plaintext, bindingOffset, BINDING_LENGTH, Charsets.US_ASCII)
                    .also { check(ASSISTED_TESTNET_KEY_DIGEST.matches(it)) }
                else -> throw IllegalStateException("Mobile Key record is invalid")
            }
            return Value(plaintext.copyOfRange(1, bindingOffset), binding)
        } finally {
            plaintext.fill(0)
        }
    }

    private fun aad(scope: String): ByteArray =
        "$ASSISTED_TESTNET_APP_ID.mobile-key.v1:$scope".toByteArray(Charsets.US_ASCII)
}
