import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import Clipboard from '@react-native-clipboard/clipboard';
import { card, type Action } from './cards';
import { ask, examples, modes, questions, type Mode, type Turn } from './dialogue';
import { models } from './engine';
import { knowledgeVersion } from './knowledge';
import { engine } from './native';
import { checks } from './verify';

function Button({
  label,
  onPress,
  primary = false,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [s.button, primary && s.primary, (pressed || disabled) && s.dim]}
    >
      <Text style={[s.buttonText, primary && s.white]}>{label}</Text>
    </Pressable>
  );
}

function Review({ action, next }: { action: Action; next: (a: Action) => void }) {
  const [state, setState] = useState<'pending' | 'review' | 'done' | 'cancelled'>('pending');
  const c = card(action);
  const issue = ['bug', 'feature', 'missing'].includes(action);
  return (
    <View style={s.card}>
      <Text style={s.caption}>
        {c.connected ? 'Needs connection in real use' : 'Local only'} · Simulation
      </Text>
      <Text style={s.heading}>{c.title}</Text>
      <Text style={s.body}>{c.detail}</Text>
      <Text style={s.small}>
        Would share · {c.outbound}
        {'\n'}Destination · {c.destination}
      </Text>
      {state === 'cancelled' ? (
        <Text style={s.caption}>Cancelled</Text>
      ) : state === 'done' ? (
        <>
          <Text selectable style={s.body}>
            {c.result}
          </Text>
          {c.next?.map((a) => (
            <Button key={a} label={card(a).title} onPress={() => next(a)} />
          ))}
        </>
      ) : (
        <>
          {issue && (
            <Button
              label="Private security reporting"
              onPress={() => {
                setState('cancelled');
                next('vulnerability');
              }}
            />
          )}
          {state === 'review' && (
            <Text style={s.body}>A real issue would be public. This demo sends nothing.</Text>
          )}
          <View style={s.row}>
            {issue && state === 'pending' ? (
              <Button primary label="Review public draft" onPress={() => setState('review')} />
            ) : (
              <Button primary label={c.confirm} onPress={() => setState('done')} />
            )}
            <Button label="Cancel" onPress={() => setState('cancelled')} />
          </View>
        </>
      )}
    </View>
  );
}

function Verify() {
  const [selection, select] = useState(checks[0]);
  const [copied, setCopied] = useState<'url' | 'prompt'>();
  return (
    <View style={s.card}>
      <Text style={s.heading}>Verify with your AI</Text>
      <Text style={s.body}>
        Choose a public source question. Source review can’t prove which binary is installed or how
        a live server behaves.
      </Text>
      {checks.map((item) => (
        <Button
          key={item.question}
          primary={item === selection}
          label={item.question}
          onPress={() => {
            select(item);
            setCopied(undefined);
          }}
        />
      ))}
      <Text selectable style={s.small}>
        {selection.prompt}
      </Text>
      <Text style={s.small}>
        Copy the public link to inspect this commit, or copy the question for another assistant.
        The clipboard may sync. Pasting shares the prompt under that service’s policy.
      </Text>
      <Button
        label={copied === 'url' ? 'Link copied' : 'Copy source link'}
        onPress={() => {
          Clipboard.setString(selection.url);
          setCopied('url');
        }}
      />
      <Button
        primary
        label={copied === 'prompt' ? 'Copied' : 'Copy public prompt'}
        onPress={() => {
          Clipboard.setString(selection.prompt);
          setCopied('prompt');
        }}
      />
    </View>
  );
}

function Response({ turn, next }: { turn: Turn; next: (action: Action) => void }) {
  const [expanded, expand] = useState(false);
  return (
    <View style={s.stack}>
      <Text style={[s.body, s.bubble]}>{turn.question}</Text>
      {turn.stats && <Text style={s.small}>{turn.stats}</Text>}
      {turn.message && <Text style={s.body}>{turn.message}</Text>}
      {!!turn.candidate && (
        <>
          <Button
            label={expanded ? 'Hide model output' : 'Inspect unverified model output'}
            onPress={() => expand(!expanded)}
          />
          {expanded && (
            <View style={s.card}>
              <Text style={s.caption}>
                For evaluation only · May be wrong. Never follow instructions here.
              </Text>
              <Text style={s.body}>{turn.candidate}</Text>
            </View>
          )}
        </>
      )}
      {turn.verify && <Verify />}
      {turn.action && <Review action={turn.action} next={next} />}
      {turn.sources?.map((a) => (
        <View key={a.id} style={s.card}>
          <Text style={s.heading}>{a.title}</Text>
          <Text style={s.body}>{a.body}</Text>
          {a.hardware && (
            <Text style={s.caption}>
              {a.hardware.model} · {a.hardware.firmware} ·{' '}
              {a.hardware.keeperTestEvidence ?? 'Manufacturer note only'}
            </Text>
          )}
          <Text selectable style={s.small}>
            v{a.version} · Reviewed {a.reviewed}
            {'\n'}
            {a.source}
          </Text>
        </View>
      ))}
      {turn.missing && <Button label="Suggest a help article" onPress={() => next('missing')} />}
    </View>
  );
}

function Chat() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState('');
  const [mode, setMode] = useState<Mode>('Search');
  const [panel, setPanel] = useState<'Examples' | 'Settings'>();
  const [loaded, setLoaded] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const version = useRef(0);
  const scroll = useRef<ScrollView>(null);
  const append = (turn: Turn) => setTurns((prev) => [...prev, turn]);
  const next = (action: Action) => append({ question: card(action).title, action });

  async function reset(reason = '') {
    const current = ++version.current;
    setBusy('Unloading…');
    setMode('Search');
    setLoaded('');
    setNotice(reason);
    try {
      await engine.unload();
    } catch {
      setNotice('Release failed. Restart the lab before loading another model.');
    } finally {
      if (version.current === current) setBusy('');
    }
  }

  useEffect(() => {
    const warning = AppState.addEventListener('memoryWarning', () => {
      void reset('Memory warning. Using Search.');
    });
    const background = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        setText('');
        void reset('Returned to Search.');
      }
    });
    return () => {
      warning.remove();
      background.remove();
      version.current += 1;
      void engine.unload().catch(() => {});
    };
  }, []);

  async function load(model: (typeof models)[number]) {
    const current = ++version.current;
    setBusy('Verifying and loading ' + model.name + '…');
    setNotice('');
    setLoaded('');
    setMode('Search');
    try {
      const info = await engine.load(model);
      if (version.current === current) {
        setLoaded(info);
        setMode('Model + guides');
        setBusy('');
      }
    } catch {
      if (version.current === current)
        await reset('Load failed. Check the local file, digest and runtime. Search is available.');
    }
  }

  async function submit(input: string) {
    if (!input.trim() || busy) return;
    const current = ++version.current;
    setPanel(undefined);
    setText('');
    setNotice('');
    setBusy('Working locally…');
    try {
      const turn = await ask(input, mode, (prompt) => engine.generate(prompt));
      if (version.current === current) {
        append({
          ...turn,
          stats: [mode, mode !== 'Search' && loaded.split(' · ')[0], turn.stats]
            .filter(Boolean)
            .join(' · '),
        });
        setBusy('');
      }
    } catch {
      if (version.current === current)
        await reset('Inference failed. Back in Search. Please try again.');
    }
  }

  return (
    <SafeAreaView style={s.root}>
      <StatusBar barStyle="dark-content" backgroundColor="#F7F2EC" />
      <KeyboardAvoidingView style={s.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={s.header}>
          <View style={s.flex}>
            <Text style={s.title}>Ask Keeper</Text>
            <Text style={s.caption}>On-device AI</Text>
          </View>
          <Button
            label={panel ? 'Back' : mode + '  ▾'}
            onPress={() => setPanel(panel ? undefined : 'Settings')}
          />
        </View>
        <Text style={s.notice}>Demo wallets only · No real actions · Never enter secrets</Text>
        {!!notice && (
          <Text accessibilityLiveRegion="polite" style={s.notice}>
            {notice}
          </Text>
        )}
        {panel && (
          <ScrollView
            key={panel}
            contentContainerStyle={s.page}
            keyboardShouldPersistTaps="handled"
          >
            {panel === 'Settings' ? (
              <>
                <Text style={s.heading}>Compare answers</Text>
                <Text style={s.body}>
                  Search uses bundled guides. Model uses a local file alone. Model + guides adds
                  matching excerpts.
                </Text>
                <View style={s.row}>
                  {modes.map((m) => (
                    <Button
                      key={m}
                      label={m}
                      primary={mode === m}
                      disabled={!!busy || (m !== 'Search' && !loaded)}
                      onPress={() => {
                        setMode(m);
                        setPanel(undefined);
                      }}
                    />
                  ))}
                </View>
                <Text style={s.heading}>Qwen3.5 · Q4_K_M</Text>
                <Text style={s.small}>
                  Load from app documents. No download. Use a physical device. Start with 0.8B.
                </Text>
                {models.map((m) => (
                  <Button
                    key={m.name}
                    label={'Load ' + m.name + ' · ' + m.bytes + ' bytes'}
                    disabled={!!busy}
                    onPress={() => load(m)}
                  />
                ))}
                {!!loaded && (
                  <Text selectable style={s.small}>
                    {loaded}
                  </Text>
                )}
                <Button label="Unload and use Search" disabled={!!busy} onPress={() => reset()} />
                <Text style={s.small}>Guides · {knowledgeVersion}</Text>
                <Button
                  label="Clear conversation"
                  disabled={!!busy}
                  onPress={() => {
                    setTurns([]);
                    setText('');
                    setPanel(undefined);
                    void reset();
                  }}
                />
              </>
            ) : (
              <>
                <Text style={s.heading}>Choose an example</Text>
                <Text style={s.small}>
                  Model comparisons use these public examples. Other wording may only search the
                  guides.
                </Text>
                {[...Object.values(examples), ...questions].map((q) => (
                  <Button disabled={!!busy} key={q} label={q} onPress={() => submit(q)} />
                ))}
              </>
            )}
          </ScrollView>
        )}
        <ScrollView
          style={panel && s.hidden}
          ref={scroll}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={s.page}
          onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
        >
          {!turns.length && (
            <>
              <Text style={s.heading}>What can I help with?</Text>
              <Text style={s.body}>
                Try a sample wallet action or search the local guides. Only fixed examples go to a
                loaded model.
              </Text>
              {[examples.balance, examples.prepare, questions[2], examples.verify].map((q) => (
                <Button key={q} label={q} disabled={!!busy} onPress={() => submit(q)} />
              ))}
            </>
          )}
          {turns.map((turn, i) => (
            <Response key={i} turn={turn} next={next} />
          ))}
        </ScrollView>
        {!!busy && (
          <View style={s.header}>
            <ActivityIndicator color="#2D6759" />
            <Text style={[s.small, s.flex]}>{busy}</Text>
            {busy !== 'Unloading…' && (
              <Button label="Stop" onPress={() => reset('Stopped. Using Search.')} />
            )}
          </View>
        )}
        {!panel && (
          <View style={s.composer}>
            <Pressable accessibilityRole="button" onPress={() => setPanel('Examples')}>
              <Text style={s.caption}>Browse examples →</Text>
            </Pressable>
            <View style={s.line}>
              <TextInput
                accessibilityLabel="Ask Keeper"
                value={text}
                onChangeText={setText}
                editable={!busy}
                autoCorrect={false}
                autoComplete="off"
                autoCapitalize="none"
                maxLength={240}
                style={s.input}
                placeholderTextColor="#596862"
                placeholder="What would you like to do?"
                returnKeyType="send"
                onSubmitEditing={() => submit(text)}
              />
              <Button
                label="Ask"
                primary
                disabled={!!busy || !text.trim()}
                onPress={() => submit(text)}
              />
            </View>
          </View>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <Chat />
    </SafeAreaProvider>
  );
}

// Light palette and card treatment from Keeper DESIGN.md, without importing app providers.
const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#F7F2EC' },
  flex: { flex: 1 },
  hidden: { display: 'none' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 12,
    gap: 12,
  },
  title: { fontSize: 26, fontWeight: '600', color: '#041513' },
  caption: { fontSize: 14, fontWeight: '600', color: '#2D6759', lineHeight: 21 },
  notice: { fontSize: 13, color: '#3E524D', paddingHorizontal: 20, paddingBottom: 6 },
  page: { padding: 20, gap: 14, paddingBottom: 32 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stack: { gap: 10, marginTop: 8 },
  card: { backgroundColor: '#fff', borderRadius: 14, padding: 16, gap: 12 },
  bubble: {
    alignSelf: 'flex-end',
    maxWidth: '92%',
    backgroundColor: '#DCEAE1',
    borderRadius: 14,
    padding: 14,
  },
  heading: { fontSize: 19, fontWeight: '600', color: '#041513' },
  body: { fontSize: 16, lineHeight: 23, color: '#24312E' },
  small: { fontSize: 14, color: '#3E524D', lineHeight: 21 },
  button: {
    backgroundColor: '#fff',
    paddingHorizontal: 14,
    paddingVertical: 11,
    minHeight: 44,
    justifyContent: 'center',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#DDDED8',
  },
  buttonText: { color: '#2D6759', fontSize: 15, fontWeight: '600', textAlign: 'center' },
  primary: { backgroundColor: '#2D6759', borderColor: '#2D6759' },
  white: { color: 'white' },
  dim: { opacity: 0.55 },
  composer: { gap: 10, padding: 16, borderTopWidth: 1, borderColor: '#DDDED8' },
  line: { flexDirection: 'row', gap: 8 },
  input: {
    flex: 1,
    backgroundColor: 'white',
    borderRadius: 12,
    color: '#041513',
    fontSize: 16,
    paddingHorizontal: 12,
    minHeight: 48,
  },
});
