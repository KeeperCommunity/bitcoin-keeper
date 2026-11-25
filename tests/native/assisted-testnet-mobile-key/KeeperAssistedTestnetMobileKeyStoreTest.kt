package com.hexa_keeper

import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.crypto.SecretKey
import javax.crypto.spec.SecretKeySpec

private val defaultScope = "a".repeat(64)
private val otherScope = "b".repeat(64)
private val binding = "c".repeat(64)
private val otherBinding = "d".repeat(64)
private val seed = ByteArray(ASSISTED_TESTNET_SEED_LENGTH) { 1 }
private val otherSeed = ByteArray(ASSISTED_TESTNET_SEED_LENGTH) { 2 }
private val encryptionKey = SecretKeySpec(ByteArray(32) { 3 }, "AES")

private class Fixture(directory: File, scope: String = defaultScope) :
    AssistedTestnetMobileKeyEncryptionKeys {
    val files = AssistedTestnetMobileKeyFiles(directory, scope)
    var key: SecretKey? = null
    var unreadableAlias = false
    var rejectWrites = false
    var writes = 0
    var generated = 0

    override fun read(): SecretKey? = key

    override fun containsAlias(): Boolean = key != null || unreadableAlias

    override fun create(): SecretKey {
        check(!containsAlias())
        key = encryptionKey
        return encryptionKey
    }

    val records = object : AssistedTestnetMobileKeyRecords {
        override fun read(): ByteArray = files.recordFile.inputStream().use {
            AssistedTestnetMobileKeyRecord.readBounded(it)
        }

        override fun writeDurably(record: ByteArray) {
            if (rejectWrites) throw IOException("Fixture write failed")
            val staged = File(files.recordFile.path + ".fixture")
            staged.writeBytes(record)
            Files.move(
                staged.toPath(),
                files.recordFile.toPath(),
                StandardCopyOption.ATOMIC_MOVE,
                StandardCopyOption.REPLACE_EXISTING
            )
            writes++
        }
    }

    fun store(): AssistedTestnetMobileKeyStore =
        AssistedTestnetMobileKeyStore(files, records, this) { generated++; seed.copyInto(it) }
}

private fun verify(actual: ByteArray, expected: ByteArray = seed) {
    try {
        check(actual.contentEquals(expected))
    } finally {
        actual.fill(0)
    }
}

private inline fun expectFailure(block: () -> Unit) {
    check(runCatching(block).isFailure) { "Unexpectedly accepted invalid Mobile Key state" }
}

private inline fun withFixture(label: String, block: (Fixture, File) -> Unit) {
    val directory = Files.createTempDirectory("keeper-assisted-key-fixture-").toFile()
    try {
        block(Fixture(directory), directory)
        println("PASS $label")
    } finally {
        check(directory.deleteRecursively())
    }
}

fun main() {
    withFixture("fresh read, bound read and bind cannot create a seed") { fixture, _ ->
        expectFailure { fixture.store().readExisting(binding) }
        expectFailure { fixture.store().readBound(binding) }
        expectFailure { fixture.store().bind(binding) }
        check(fixture.writes == 0 && fixture.generated == 0 && fixture.key == null)
    }

    withFixture("prepare persists, validates readback and reuses exact seed") { fixture, _ ->
        verify(fixture.store().prepare())
        verify(fixture.store().prepare())
        verify(fixture.store().readExisting(binding))
        check(fixture.writes == 1 && fixture.generated == 1)
    }

    withFixture("platform SecureRandom produces distinct seeds with durable readback") { fixture, directory ->
        val other = Fixture(directory, otherScope)
        val firstStore = AssistedTestnetMobileKeyStore(fixture.files, fixture.records, fixture)
        val secondStore = AssistedTestnetMobileKeyStore(other.files, other.records, other)
        val first = firstStore.prepare()
        val second = secondStore.prepare()
        try {
            check(first.size == ASSISTED_TESTNET_SEED_LENGTH && second.size == ASSISTED_TESTNET_SEED_LENGTH)
            check(!first.contentEquals(second))
            verify(firstStore.readExisting(binding), first)
            verify(secondStore.readExisting(binding), second)
        } finally {
            first.fill(0)
            second.fill(0)
        }
    }

    withFixture("bind is durable, idempotent and immutable") { fixture, _ ->
        verify(fixture.store().prepare())
        expectFailure { fixture.store().readBound(binding) }
        verify(fixture.store().bind(binding))
        verify(fixture.store().bind(binding))
        verify(fixture.store().readBound(binding))
        expectFailure { fixture.store().bind(otherBinding) }
        expectFailure { fixture.store().readBound(otherBinding) }
        expectFailure { fixture.store().readExisting(otherBinding) }
        verify(fixture.store().readExisting(binding))
        verify(fixture.store().readBound(binding))
        check(fixture.writes == 2 && fixture.generated == 1)
    }

    withFixture("fresh restore is bound and never invokes seed generation") { original, directory ->
        verify(original.store().restore(binding, seed))
        verify(original.store().restore(binding, seed))
        verify(original.store().readBound(binding))
        expectFailure { original.store().restore(otherBinding, seed) }
        expectFailure { original.store().restore(binding, otherSeed) }
        val replacementDir = File(directory, "replacement")
        check(replacementDir.mkdir())
        val replacement = Fixture(replacementDir)
        verify(replacement.store().restore(binding, seed))
        verify(replacement.store().readBound(binding))
        check(original.generated == 0 && original.writes == 1 && replacement.writes == 1)
    }

    withFixture("restore can bind only the same unbound seed") { fixture, _ ->
        verify(fixture.store().prepare())
        expectFailure { fixture.store().restore(binding, otherSeed) }
        check(fixture.writes == 1)
        verify(fixture.store().restore(binding, seed))
        verify(fixture.store().readBound(binding))
        check(fixture.generated == 1 && fixture.writes == 2)
    }

    withFixture("corruption never creates or restores a replacement") { fixture, _ ->
        verify(fixture.store().restore(binding, seed))
        val original = fixture.files.recordFile.readBytes()
        for (index in original.indices) {
            val tampered = original.copyOf()
            tampered[index] = (tampered[index].toInt() xor 1).toByte()
            fixture.files.recordFile.writeBytes(tampered)
            expectFailure { fixture.store().prepare() }
            expectFailure { fixture.store().restore(binding, seed) }
        }
        fixture.files.recordFile.writeBytes(original)
        verify(fixture.store().readBound(binding))
        check(fixture.writes == 1 && fixture.generated == 0)
    }

    withFixture("copied ciphertext authenticates scope even with the same fixture encryption key") { fixture, directory ->
        verify(fixture.store().restore(binding, seed))
        val other = Fixture(directory, otherScope)
        other.key = fixture.key
        other.files.recordFile.writeBytes(fixture.files.recordFile.readBytes())
        expectFailure { other.store().readBound(binding) }
        expectFailure { other.store().restore(binding, seed) }
        verify(fixture.store().readBound(binding))
    }

    withFixture("absent, unreadable and orphaned storage fail closed") { fixture, _ ->
        fixture.unreadableAlias = true
        expectFailure { fixture.store().prepare() }
        expectFailure { fixture.store().restore(binding, seed) }
        fixture.unreadableAlias = false
        fixture.key = encryptionKey
        expectFailure { fixture.store().prepare() }
        expectFailure { fixture.store().restore(binding, seed) }
        fixture.key = null
        for (suffix in listOf(".new", ".bak")) {
            val sidecar = File(fixture.files.recordFile.path + suffix)
            check(sidecar.createNewFile())
            expectFailure { fixture.store().prepare() }
            expectFailure { fixture.store().restore(binding, seed) }
            check(sidecar.delete())
        }
        check(fixture.generated == 0 && fixture.writes == 0)
    }

    withFixture("failed first write leaves no path for accidental regeneration") { fixture, _ ->
        fixture.rejectWrites = true
        expectFailure { fixture.store().prepare() }
        fixture.rejectWrites = false
        expectFailure { fixture.store().prepare() }
        expectFailure { fixture.store().restore(binding, seed) }
        check(fixture.generated == 1 && fixture.writes == 0)
    }

    withFixture("failed bind preserves the original unbound seed") { fixture, _ ->
        verify(fixture.store().prepare())
        fixture.rejectWrites = true
        expectFailure { fixture.store().bind(binding) }
        verify(fixture.store().readExisting(binding))
        expectFailure { fixture.store().readBound(binding) }
        fixture.rejectWrites = false
        verify(fixture.store().bind(binding))
        verify(fixture.store().readBound(binding))
    }

    withFixture("invalid scope, binding, seed and record lengths reject") { fixture, directory ->
        expectFailure { Fixture(directory, "../escape") }
        expectFailure { fixture.store().restore(binding.uppercase(), seed) }
        expectFailure { fixture.store().restore(binding, ByteArray(31)) }
        expectFailure { fixture.store().restore(binding, ByteArray(33)) }
        check(fixture.generated == 0 && fixture.writes == 0)
        val exact = AssistedTestnetMobileKeyRecord.encrypt(seed, binding, encryptionKey, defaultScope)
        expectFailure { AssistedTestnetMobileKeyRecord.readBounded(ByteArrayInputStream(exact.copyOf(exact.size - 1))) }
        expectFailure { AssistedTestnetMobileKeyRecord.readBounded(ByteArrayInputStream(exact + 0.toByte())) }
    }

    withFixture("concurrent prepare creates exactly one candidate and conflicting bind has one winner") { fixture, _ ->
        val executor = Executors.newFixedThreadPool(6)
        try {
            val upcoming = (0 until 16).map { executor.submit<ByteArray> { fixture.store().prepare() } }
            upcoming.forEach { verify(it.get(5, TimeUnit.SECONDS)) }
            check(fixture.generated == 1 && fixture.writes == 1)
            val results = listOf(binding, otherBinding).map { value ->
                executor.submit<Boolean> {
                    runCatching { verify(fixture.store().bind(value)) }.isSuccess
                }
            }
            val committed = results.map { it.get(5, TimeUnit.SECONDS) }
            check(committed.count { it } == 1)
            verify(fixture.store().readBound(if (committed[0]) binding else otherBinding))
            check(fixture.writes == 2)
        } finally {
            executor.shutdownNow()
        }
    }
}
