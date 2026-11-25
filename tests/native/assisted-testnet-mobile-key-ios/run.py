from pathlib import Path
import os
import plistlib
import subprocess
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET


ROOT = Path(__file__).resolve().parents[3]
IOS = ROOT / "ios"
PROJECT = IOS / "hexa_keeper.xcodeproj"
NATIVE = IOS / "hexa_keeper"
STORE = NATIVE / "KeeperAssistedTestnetMobileKeyStore.m"
BRIDGE = NATIVE / "KeeperAssistedTestnetMobileKey.m"
CAPABILITY = "-DKEEPER_ASSISTED_TESTNET=1"
CONFIGURATION = "AssistedTestnetRelease"
TRIAL_ID = "io.hexawallet.keeper.assistedtestnet"


def run(*args):
    subprocess.run(args, check=True, cwd=ROOT)


def output(*args):
    return subprocess.check_output(args, cwd=ROOT)


def check_build_declarations():
    project = plistlib.loads(output("plutil", "-convert", "xml1", "-o", "-", PROJECT / "project.pbxproj"))
    objects = project["objects"]
    targets = {target["name"]: target for target in objects.values() if target.get("isa") == "PBXNativeTarget"}

    def configurations(target):
        keys = objects[target["buildConfigurationList"]]["buildConfigurations"]
        return {objects[key]["name"]: objects[key] for key in keys}

    production = configurations(targets["hexa_keeper"])
    development = configurations(targets["hexa_keeper_dev"])
    assert set(production) == {"Debug", "Release"}
    assert set(development) == {"Debug", "Release", CONFIGURATION}
    for configuration in (*production.values(), development["Debug"], development["Release"]):
        settings = configuration["buildSettings"]
        assert settings["PRODUCT_BUNDLE_IDENTIFIER"] != TRIAL_ID
        assert "KEEPER_ASSISTED_TESTNET=1" not in settings.get("GCC_PREPROCESSOR_DEFINITIONS", [])

    trial = development[CONFIGURATION]["buildSettings"]
    assert trial["PRODUCT_BUNDLE_IDENTIFIER"] == TRIAL_ID
    assert "KEEPER_ASSISTED_TESTNET=1" in trial["GCC_PREPROCESSOR_DEFINITIONS"]
    assert "PROVISIONING_PROFILE" not in trial
    assert "DEVELOPMENT_TEAM" not in trial
    assert set(trial["EXCLUDED_SOURCE_FILE_NAMES"]) >= {
        "GoogleService-Info.plist", "hexa_keeper_dev-Info.plist", "cloudbackup.m", "CloudBackupHelper.swift",
    }
    assert plistlib.loads((IOS / trial["CODE_SIGN_ENTITLEMENTS"]).read_bytes()) == {}
    plist = plistlib.loads((IOS / trial["INFOPLIST_FILE"]).read_bytes())
    assert plist["KeeperAssistedTestnet"] is True
    assert plist["CFBundleIdentifier"] == "$(PRODUCT_BUNDLE_IDENTIFIER)"
    assert not {"CFBundleURLTypes", "NSUbiquitousContainers", "UIBackgroundModes"} & plist.keys()

    scheme = ET.parse(PROJECT / "xcshareddata/xcschemes/hexa_keeper_assisted_testnet.xcscheme")
    assert scheme.find("LaunchAction").get("buildConfiguration") == CONFIGURATION
    entry = scheme.find("BuildAction/BuildActionEntries/BuildActionEntry")
    assert entry.get("buildForArchiving") == "NO"
    assert entry.find("BuildableReference").get("BlueprintName") == "hexa_keeper_dev"
    print("Passed isolated iOS build declaration checks", flush=True)


def check_native_store(headers):
    macos_sdk = output("xcrun", "--sdk", "macosx", "--show-sdk-path").decode().strip()
    executable = headers / "StoreHostTests"
    run("xcrun", "--sdk", "macosx", "clang", "-isysroot", macos_sdk, "-fobjc-arc", "-fblocks",
        "-Wall", "-Wextra", "-Werror", CAPABILITY, "-I", NATIVE,
        "-DSecItemCopyMatching=KeeperHostSecItemCopyMatching", "-DSecItemAdd=KeeperHostSecItemAdd",
        "-DSecItemUpdate=KeeperHostSecItemUpdate", "-framework", "Foundation", "-framework", "Security",
        STORE, Path(__file__).with_name("StoreHostTests.m"), "-o", executable)
    run(executable)


def check_trial_environment(scratch):
    environment_root = scratch / "env"
    review = Path("android/assisted-testnet.env")
    pinned_file = environment_root / review
    pinned_file.parent.mkdir(parents=True)
    pinned_file.write_bytes((ROOT / review).read_bytes())
    selector = scratch / "envfile-selector"
    verifier = IOS / "scripts/verify-retired-env.rb"
    reader = ROOT / "node_modules/react-native-config/ios/ReactNativeConfig"
    args = ["ruby", verifier, reader, environment_root, selector]
    env = {"PATH": os.environ["PATH"], "CONFIGURATION": CONFIGURATION}

    def check(config, success, expected_error=""):
        result = subprocess.run(args, env=config, capture_output=True, text=True, cwd=environment_root)
        assert (result.returncode == 0) == success, "Unexpected trial environment verifier result"
        assert expected_error in result.stderr
        assert "unreviewed-synthetic-value" not in result.stdout + result.stderr

    check(env, False, "Set ENVFILE=android/assisted-testnet.env")
    check({**env, "ENVFILE": ".env.production"}, False, "Set ENVFILE=android/assisted-testnet.env")
    env["ENVFILE"] = str(review)
    check(env, True)
    selector.write_text(".env.production\n")
    check(env, False, "iOS codegen environment differs")
    selector.unlink()
    original = pinned_file.read_text()
    pinned_file.write_text(original + "\nUNREVIEWED=unreviewed-synthetic-value\n")
    check(env, False, "requires the reviewed Assisted Testnet environment")
    print("Passed the iOS trial environment and effective codegen guard", flush=True)


def check_ios_compilation(headers):
    simulator_sdk = output("xcrun", "--sdk", "iphonesimulator", "--show-sdk-path").decode().strip()
    react = ROOT / "node_modules/react-native"
    (headers / "React").symlink_to(react / "React/Base")
    (headers / "RCTDeprecation").symlink_to(react / "ReactApple/Libraries/RCTFoundation/RCTDeprecation/Exported")
    clang = ("xcrun", "--sdk", "iphonesimulator", "clang", "-target", "arm64-apple-ios15.1-simulator",
             "-isysroot", simulator_sdk, "-fobjc-arc", "-fsyntax-only", "-Wall", "-Wextra", "-Werror")
    run(*clang, CAPABILITY, "-I", headers, STORE, BRIDGE)
    run(*clang, STORE, BRIDGE)
    print("Passed iOS SDK syntax checks for the activated and inactive bridge", flush=True)


if __name__ == "__main__":
    check_build_declarations()
    with TemporaryDirectory(prefix="keeper-ios-mobile-key-") as directory:
        scratch = Path(directory)
        check_trial_environment(scratch)
        check_native_store(scratch)
        check_ios_compilation(scratch)
