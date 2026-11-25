#!/usr/bin/env ruby
# frozen_string_literal: true

# Use react-native-config's own reader so this checks the same ENVFILE,
# /tmp/envfile override, and .env fallback that its code generator will use.
reader_directory, environment_root, selector_path = ARGV
abort('Missing react-native-config environment inputs') unless reader_directory && environment_root
selector_path ||= '/tmp/envfile'

assisted_testnet = ENV['CONFIGURATION'] == 'AssistedTestnetRelease'
if assisted_testnet
  trial_env = 'android/assisted-testnet.env'
  trial_path = File.expand_path(trial_env, environment_root)
  abort('Set ENVFILE=android/assisted-testnet.env for the isolated iOS build') unless
    ENV['ENVFILE'] == trial_env && File.file?(trial_path)
  if File.exist?(selector_path) && ![trial_env, trial_path].include?(File.read(selector_path).strip)
    abort('iOS codegen environment differs from the reviewed Assisted Testnet file')
  end
end

# react-native-config prefers the shared selector over ENVFILE. Recheck it in
# the pod codegen phase, after the release lane's earlier preflight check.
if File.basename(ENV['ENVFILE'].to_s) == '.env.production'
  production_env = File.expand_path(ENV['ENVFILE'])
  abort('Reviewed production environment is missing during iOS codegen') unless File.file?(production_env)
  if File.exist?(selector_path) && File.read(selector_path).strip != production_env
    abort('iOS codegen environment differs from the reviewed .env.production')
  end
end

retired_names = %w[GASFREE_API_KEY GASFREE_API_SECRET LETS_EXCHANGE_API_KEY]
retired_names += retired_names.map { |name| "RN_#{name}" }
failure = 'Retired API credentials must not be included in an iOS build'

abort(failure) if retired_names.any? { |name| ENV.key?(name) }

require File.join(reader_directory, 'ReadDotEnv')
dotenv, = read_dot_env(environment_root)
abort(failure) if retired_names.any? { |name| dotenv.key?(name) }

if assisted_testnet
  expected_trial_env = {
    'KEEPER_ASSISTED_TESTNET' => 'true',
    'ENVIRONMENT' => 'ASSISTED_TESTNET',
    'RELAY' => 'http://127.0.0.1:1/',
    'SIGNING_SERVER_TESTNET' => 'http://127.0.0.1:1/',
    'SIGNING_SERVER_MAINNET' => 'http://127.0.0.1:1/',
    'CHANNEL_URL' => 'http://127.0.0.1:1/',
    'HEXA_ID_TESTNET' => 'keeper-assisted-testnet-disabled',
    'HEXA_ID_MAINNET' => 'keeper-assisted-testnet-disabled',
    'ENC_KEY_STORAGE_IDENTIFIER' => 'KEEPER-ASSISTED-TESTNET-KEY',
  }
  abort('The isolated iOS build requires the reviewed Assisted Testnet environment') unless
    dotenv == expected_trial_env
end
