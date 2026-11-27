import React, { useCallback, useState } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity,
  Modal, Image,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';
import {
  getGoals, updateGoals, getSetting, setSetting, Goals, resetDatabase,
  getAllProgressPhotoUris,
} from '../db/database';
import { logError } from '../utils/logError';
import { rescheduleReminders } from '../utils/reminders';
import { Card, SectionHeader, Btn, SelectBtn, PickerModal, Toggle } from '../components/ui';
import { useTheme } from '../contexts/ThemeContext';
import { useCustomAlert } from '../contexts/AlertContext';
import { HeaderBack } from '../components/HeaderBack';
import { TITLE_STYLE } from '../constants/fonts';
import { SheetScroll, SheetInput } from '../components/SheetKeyboard';
import { RefreshScrollView } from '../components/PullToRefresh';
import { useTurnOnSteps, StepsGoalModal, formatK } from '../components/StepsWidget';
import { AccountCard } from '../components/AccountCard';
import { disableSteps, stepsEnabledSetting, hasActivityPermission } from '../utils/stepPermission';
import { getStepMode } from '../modules/step-counter';
import { exportBackup, estimateBackupSize, formatBytes, lastBackupAt, pickBackupFile, restoreBackup } from '../utils/backup';

// Option generators
const range = (start: number, end: number, step = 1) => {
  const arr = [];
  for (let i = start; i <= end; i += step) arr.push(i);
  return arr;
};

const WATER_OPTS   = range(1, 6, 0.5).map(v => ({ label: `${v} L`, value: String(v) }));
const PROTEIN_OPTS = range(60, 300, 5).map(v => ({ label: `${v} g`, value: String(v) }));
const CAL_OPTS     = range(1200, 5000, 50).map(v => ({ label: `${v} kcal`, value: String(v) }));
const WEIGHT_OPTS  = range(40, 150, 0.5).map(v => ({ label: `${v} kg`, value: String(v) }));

type ModalKey = 'water'|'protein'|'calories'|'weight'|null;

export default function SettingsScreen() {
  const { showAlert } = useCustomAlert();
  const { C, isDark, toggleDark } = useTheme();
  const [goals,    setGoals]    = useState<Goals | null>(null);
  const [name,     setNameVal]  = useState('Athlete');
  const [modal,    setModal]    = useState<ModalKey>(null);
  const [profilePic, setProfilePic] = useState<string | null>(null);
  const [editProfileVisible, setEditProfileVisible] = useState(false);
  const [editNameText, setEditNameText] = useState('');
  const stepsSupported = getStepMode() !== 'none';
  const [stepsOn, setStepsOn] = useState(false);
  const [stepsGoalOpen, setStepsGoalOpen] = useState(false);
  const turnOnSteps = useTurnOnSteps();
  const [lastBackup, setLastBackup] = useState(0);
  const [backupBusy, setBackupBusy] = useState(false);

  const load = useCallback(() => {
    setGoals(getGoals());
    setLastBackup(lastBackupAt());
    // On only if turned on here AND the permission is still allowed in phone settings
    if (stepsEnabledSetting()) hasActivityPermission().then(setStepsOn);
    else setStepsOn(false);
    setNameVal(getSetting('name', 'Athlete'));
    setProfilePic(getSetting('profile_pic', '') || null);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const styles = makeStyles(C, isDark);

  if (!goals) return null;

  // A goal is saved the moment it's picked
  const merged = goals;
  const saveGoal = (key: keyof Goals, val: number) => {
    updateGoals({ [key]: val });
    setGoals(getGoals());
  };

  const runExport = async (withPhotos: boolean) => {
    setBackupBusy(true);
    try {
      const ok = await exportBackup(withPhotos);
      if (!ok) showAlert('Not available', "Sharing isn't available on this phone.");
      setLastBackup(lastBackupAt());
    } catch (e) {
      logError('exportBackup', e);
      showAlert('Backup failed', 'Could not create the backup file. Please try again.');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleExport = async () => {
    if (backupBusy) return;
    setBackupBusy(true);
    let size;
    try { size = await estimateBackupSize(); } finally { setBackupBusy(false); }
    if (!size || size.photoCount === 0) { runExport(false); return; }
    showAlert(
      'Include progress photos?',
      `You have ${size.photoCount} progress photo${size.photoCount === 1 ? '' : 's'}. With photos the file is bigger and may be too large for WhatsApp or email.`,
      [
        { text: `No (${formatBytes(size.withoutPhotos)})`, onPress: () => runExport(false) },
        { text: `Yes (${formatBytes(size.withPhotos)})`, onPress: () => runExport(true) },
      ]
    );
  };

  const handleImport = async () => {
    if (backupBusy) return;
    let picked;
    try {
      picked = await pickBackupFile();
    } catch (e) {
      logError('pickBackup', e);
      showAlert('Could not open the file', 'Please try again.');
      return;
    }
    if (!picked.ok) {
      if (picked.reason === 'invalid') showAlert('Not a GainQuest backup', "This file isn't a GainQuest backup, so nothing was changed.");
      if (picked.reason === 'newer') showAlert('Update GainQuest first', 'This backup was made with a newer version of GainQuest. Update the app, then import it again.');
      return;
    }
    const { backup, summary } = picked;
    const when = isNaN(summary.exportedAt.getTime()) ? 'this backup'
      : `the backup from ${summary.exportedAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
    const parts = [
      `${summary.daysLogged} day${summary.daysLogged === 1 ? '' : 's'} logged`,
      `${summary.workouts} workout${summary.workouts === 1 ? '' : 's'}`,
      summary.photos > 0 ? `${summary.photos} photo${summary.photos === 1 ? '' : 's'}` : 'no photos',
    ];
    showAlert(
      'Replace all your data?',
      `This will replace everything in GainQuest on this phone with ${when} (${parts.join(', ')}). This can't be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Replace',
          style: 'destructive',
          onPress: async () => {
            setBackupBusy(true);
            try {
              await restoreBackup(backup);
              load();
              showAlert('Backup restored ✓', 'Your data has been restored from the backup.');
            } catch (e) {
              logError('restoreBackup', e);
              showAlert('Restore failed', 'Nothing was changed. The backup file may be damaged.');
            } finally {
              setBackupBusy(false);
            }
          },
        },
      ]
    );
  };

  const lastBackupText = (() => {
    if (!lastBackup) return 'No backup yet';
    const days = Math.floor((Date.now() - lastBackup) / 86_400_000);
    if (days <= 0) return 'Last backup: today';
    if (days === 1) return 'Last backup: yesterday';
    return `Last backup: ${days} days ago`;
  })();

  const handleResetData = () => {
    showAlert(
      'Reset All Data?',
      'This will permanently delete all daily logs, workout history, PRs, weight entries, progress photos, and reset goals back to clean defaults. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset Everything',
          style: 'destructive',
          onPress: async () => {
            const photoUris = getAllProgressPhotoUris();
            resetDatabase();
            rescheduleReminders(); // reminders are off after a reset → clears scheduled notifications
            await Promise.all(photoUris.map(uri =>
              FileSystem.deleteAsync(uri, { idempotent: true }).catch(e => logError('resetPhotos', e))
            ));
            load();
            showAlert('App Reset ✓', 'All entries and logs have been reset.');
          },
        },
      ]
    );
  };

  const pickProfileImage = async () => {
    try {
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== 'granted') {
        showAlert('Permission needed', 'Allow photo access to set a profile picture.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: 'images',
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.7,
      });
      if (!result.canceled && result.assets[0]) {
        const uri = result.assets[0].uri;
        setSetting('profile_pic', uri);
        setProfilePic(uri);
      }
    } catch (e) {
      showAlert('Error', 'Could not pick image.');
    }
  };

  const saveProfile = () => {
    const n = editNameText.trim() || 'Athlete';
    setNameVal(n);
    setSetting('name', n);
    setEditProfileVisible(false);
    showAlert('Profile Updated ✓', `Name set to "${n}"`);
  };

  const initials = name
    .split(' ')
    .map(w => w[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);

  const modalOptions: Record<NonNullable<ModalKey>, { opts: {label:string;value:string}[]; key: keyof Goals }> = {
    water:    { opts: WATER_OPTS,   key: 'water_goal' },
    protein:  { opts: PROTEIN_OPTS, key: 'protein_goal' },
    calories: { opts: CAL_OPTS,     key: 'calorie_goal' },
    weight:   { opts: WEIGHT_OPTS,  key: 'weight_goal' },
  };

  const toggleSteps = async () => {
    if (stepsOn) {
      await disableSteps();
      setStepsOn(false);
    } else {
      const on = await turnOnSteps();
      setStepsOn(on);
      // No default goal: ask for one right after turning steps on
      if (on && !(getGoals().steps_goal > 0)) setTimeout(() => setStepsGoalOpen(true), 400);
    }
  };

  const curModal = modal ? (modalOptions as any)[modal] : null;

  return (
    <SafeAreaView style={styles.safe}>
      <View style={[styles.header, { flexDirection: 'row', alignItems: 'center', gap: 12 }]}>
        <HeaderBack self="/settings" />
        <Text style={styles.headerTitle}>Settings</Text>
      </View>

      <RefreshScrollView contentContainerStyle={styles.scroll} onRefresh={load}>

        {/* ── Profile Card ────────────────────────────────────────────────── */}
        <View style={styles.profileCard}>
          <TouchableOpacity style={styles.avatarWrap} onPress={pickProfileImage} activeOpacity={0.8}>
            {profilePic ? (
              <Image source={{ uri: profilePic }} style={styles.avatarImg} />
            ) : (
              <View style={[styles.avatarPlaceholder, { backgroundColor: C.accent + '22' }]}>
                <Text style={[styles.avatarInitials, { color: C.accent }]}>{initials}</Text>
              </View>
            )}
            <View style={[styles.avatarEditBadge, { backgroundColor: C.accent }]}>
              <Ionicons name="camera" size={12} color="#fff" />
            </View>
          </TouchableOpacity>

          <View style={styles.profileInfo}>
            <Text style={styles.profileName}>{name}</Text>
            <Text style={styles.profileSub}>GainQuest Athlete</Text>
            <View style={styles.profileGoalRow}>
              <Ionicons name="scale-outline" size={12} color={C.muted} />
              <Text style={styles.profileGoalTxt}>  Goal: {merged.weight_goal} kg</Text>
              <Ionicons name="restaurant-outline" size={12} color={C.muted} style={{ marginLeft: 10 }} />
              <Text style={styles.profileGoalTxt}>  {merged.protein_goal}g protein</Text>
            </View>
          </View>

          <TouchableOpacity
            style={[styles.editProfileBtn, { borderColor: C.accent }]}
            onPress={() => { setEditNameText(name); setEditProfileVisible(true); }}
          >
            <Ionicons name="pencil-outline" size={14} color={C.accent} />
            <Text style={[styles.editProfileTxt, { color: C.accent }]}>Edit</Text>
          </TouchableOpacity>
        </View>

        {/* ── Account (optional: Friends & Leaderboard) ───────────────── */}
        <SectionHeader title="Account" icon="person-circle-outline" />
        <AccountCard />

        {/* ── Goals ────────────────────────────────────────────────────── */}
        <SectionHeader title="Daily Goals" icon="locate-outline" />
        <Card accent={C.accent}>
          <View style={styles.section}>
            <SelectBtn label="Water Goal"
              value={`${merged.water_goal} L / day`}
              color={C.water}
              icon="water-outline"
              onPress={() => setModal('water')} />
            <SelectBtn label="Protein Goal"
              value={`${merged.protein_goal} g / day`}
              color={C.protein}
              icon="restaurant-outline"
              onPress={() => setModal('protein')} />
            <SelectBtn label="Calorie Goal"
              value={`${merged.calorie_goal} kcal / day`}
              color={C.calories}
              icon="flame-outline"
              onPress={() => setModal('calories')} />
            <SelectBtn label="Weight Goal"
              value={`${merged.weight_goal} kg`}
              color={C.water}
              icon="scale-outline"
              onPress={() => setModal('weight')} />
            {stepsSupported && (
              <SelectBtn label="Steps Goal"
                value={merged.steps_goal > 0 ? `${formatK(merged.steps_goal)} steps / day` : 'Not set'}
                color={C.teal}
                icon="footsteps-outline"
                onPress={() => setStepsGoalOpen(true)} />
            )}
          </View>
        </Card>

        {/* ── Steps ────────────────────────────────────────────────────── */}
        {stepsSupported && (
          <>
            <SectionHeader title="Steps" icon="footsteps-outline" />
            <Card accent={C.teal}>
              <View style={styles.section}>
                <View style={styles.prefRow}>
                  <View style={{ flex: 1, paddingRight: 12 }}>
                    <Text style={styles.prefLabel}>Step tracking</Text>
                    <Text style={styles.prefSub}>
                      {getStepMode() === 'chip'
                        ? "Counts steps with your phone's step sensor, even when the app is closed"
                        : "Counts steps with your phone's motion sensor (shows a small notification while counting)"}
                    </Text>
                  </View>
                  <Toggle value={stepsOn} onToggle={toggleSteps} />
                </View>
              </View>
            </Card>
          </>
        )}

        {/* ── Preferences ──────────────────────────────────────────────── */}
        <SectionHeader title="Preferences" icon="settings-outline" />
        <Card accent="#607D8B">
          <View style={styles.section}>
            <View style={styles.prefRow}>
              <View>
                <Text style={styles.prefLabel}>Dark Mode</Text>
                <Text style={styles.prefSub}>Switch between light and dark themes</Text>
              </View>
              <Toggle value={isDark} onToggle={toggleDark} />
            </View>
          </View>
        </Card>

        {/* ── Backup ───────────────────────────────────────────────────── */}
        <SectionHeader title="Backup" icon="cloud-upload-outline" />
        <Card accent={C.accent}>
          <View style={styles.section}>
            <Text style={styles.prefLabel}>{lastBackupText}</Text>
            <Text style={[styles.prefSub, { marginTop: 2 }]}>
              Save a backup file to Google Drive, WhatsApp or email, to keep your data safe or move it to a new phone. Import replaces all data on this phone with the backup.
            </Text>
            <View style={{ marginTop: 14 }}>
              <Btn
                label={backupBusy ? 'Working…' : 'Export backup'}
                icon="share-outline"
                color={C.accent}
                onPress={handleExport}
              />
            </View>
            <View style={{ marginTop: 10 }}>
              <Btn
                label="Import backup"
                icon="download-outline"
                color={C.accent}
                outline
                onPress={handleImport}
              />
            </View>
          </View>
        </Card>

        {/* ── Data Management (no "Danger Zone" header) ────────────────── */}
        <SectionHeader title="Data Management" icon="server-outline" />
        <Card accent={C.red}>
          <View style={styles.section}>
            <Text style={styles.dangerText}>
              Resetting will permanently erase all workout sessions, exercises, daily logs, food and water records, PRs, and custom goals back to fresh start.
            </Text>
            <View style={{ marginTop: 16 }}>
              <Btn
                label="Reset All App Data"
                icon="trash-outline"
                color={C.red}
                onPress={handleResetData}
              />
            </View>
          </View>
        </Card>

      </RefreshScrollView>

      <StepsGoalModal visible={stepsGoalOpen} current={merged.steps_goal || 0}
        onClose={() => setStepsGoalOpen(false)} onSaved={() => setGoals(getGoals())} />

      {/* Picker modal for any goal */}
      {modal && curModal && (
        <PickerModal
          visible={true}
          title={`Set ${modal.charAt(0).toUpperCase() + modal.slice(1)} Goal`}
          options={curModal.opts}
          onSelect={v => {
            const num = parseFloat(v);
            if (!isNaN(num)) saveGoal(curModal.key, num);
            setModal(null);
          }}
          onClose={() => setModal(null)}
        />
      )}

      {/* Edit Profile Modal */}
      <Modal visible={editProfileVisible} transparent animationType="slide" onRequestClose={() => setEditProfileVisible(false)}>
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setEditProfileVisible(false)}>
          <TouchableOpacity activeOpacity={1} style={[styles.editModalSheet, { backgroundColor: C.card }]} onPress={e => e.stopPropagation()}>
            <View style={styles.editModalHandle} />
            <SheetScroll reserve={80}>
            <Text style={[styles.editModalTitle, { color: C.text }]}>Edit Profile</Text>

            <TouchableOpacity style={[styles.bigAvatarWrap]} onPress={pickProfileImage} activeOpacity={0.8}>
              {profilePic ? (
                <Image source={{ uri: profilePic }} style={styles.bigAvatar} />
              ) : (
                <View style={[styles.bigAvatar, { backgroundColor: C.accent + '22', alignItems: 'center', justifyContent: 'center' }]}>
                  <Text style={[styles.avatarInitials, { color: C.accent, fontSize: 32 }]}>{initials}</Text>
                </View>
              )}
              <View style={[styles.bigAvatarBadge, { backgroundColor: C.accent }]}>
                <Ionicons name="camera" size={16} color="#fff" />
              </View>
            </TouchableOpacity>
            <Text style={[styles.editModalHint, { color: C.muted }]}>Tap photo to change</Text>

            <Text style={[styles.editModalLabel, { color: C.muted }]}>YOUR NAME</Text>
            <SheetInput
              style={[styles.editNameInput, { backgroundColor: isDark ? 'rgba(255,255,255,0.07)' : C.bg, color: C.text, borderColor: C.border }]}
              value={editNameText}
              onChangeText={setEditNameText}
              placeholder="Enter your name"
              placeholderTextColor={C.muted}
              autoCapitalize="words"
            />

            <TouchableOpacity style={[styles.saveProfileBtn, { backgroundColor: C.accent }]} onPress={saveProfile}>
              <Ionicons name="checkmark-circle" size={18} color="#fff" />
              <Text style={styles.saveProfileBtnTxt}>Save Profile</Text>
            </TouchableOpacity>
            </SheetScroll>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>
    </SafeAreaView>
  );
}

function makeStyles(C: any, isDark: boolean) { return StyleSheet.create({
  safe:         { flex: 1, backgroundColor: C.bg },
  header:       { paddingHorizontal: 16, paddingVertical: 14, backgroundColor: C.bg, borderBottomWidth: 1, borderBottomColor: C.border },
  headerTitle:  { ...TITLE_STYLE, color: C.text },  scroll:       { padding: 16, paddingBottom: 40 },
  section:      { padding: 16 },

  // Profile card
  profileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: C.card,
    borderRadius: 20,
    padding: 16,
    marginBottom: 20,
    borderWidth: 1,
    borderColor: C.border,
  },
  avatarWrap: { position: 'relative', marginRight: 14 },
  avatarImg: { width: 64, height: 64, borderRadius: 32, borderWidth: 2, borderColor: C.accent },
  avatarPlaceholder: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: C.accent + '44' },
  avatarInitials: { fontSize: 22, fontWeight: '800' },
  avatarEditBadge: { position: 'absolute', bottom: 0, right: 0, width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: C.bg },
  profileInfo: { flex: 1 },
  profileName: { fontSize: 18, fontWeight: '800', color: C.text, marginBottom: 2 },
  profileSub: { fontSize: 11, color: C.muted, marginBottom: 6 },
  profileGoalRow: { flexDirection: 'row', alignItems: 'center' },
  profileGoalTxt: { fontSize: 11, color: C.muted },
  editProfileBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, borderWidth: 1 },
  editProfileTxt: { fontSize: 12, fontWeight: '700' },

  prefRow:      { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 8 },
  prefLabel:    { fontSize: 14, color: C.text, fontWeight: '600' },
  prefSub:      { fontSize: 11, color: C.muted, marginTop: 2 },
  dangerText:   { fontSize: 13, color: C.muted, lineHeight: 20 },

  // Edit profile modal
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  editModalSheet: { borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 24, paddingBottom: 40 },
  editModalHandle: { width: 40, height: 4, borderRadius: 2, backgroundColor: isDark ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.15)', alignSelf: 'center', marginBottom: 20 },
  editModalTitle: { fontSize: 20, fontWeight: '800', marginBottom: 20, textAlign: 'center' },
  bigAvatarWrap: { position: 'relative', alignSelf: 'center', marginBottom: 8 },
  bigAvatar: { width: 100, height: 100, borderRadius: 50 },
  bigAvatarBadge: { position: 'absolute', bottom: 4, right: 4, width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: isDark ? C.card : '#fff' },
  editModalHint: { fontSize: 12, textAlign: 'center', marginBottom: 20 },
  editModalLabel: { fontSize: 11, fontWeight: '700', letterSpacing: 0.8, marginBottom: 8 },
  editNameInput: { borderRadius: 14, borderWidth: 1, paddingHorizontal: 16, paddingVertical: 13, fontSize: 16, fontWeight: '600', marginBottom: 20 },
  saveProfileBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 15, borderRadius: 16, elevation: 4 },
  saveProfileBtnTxt: { color: '#fff', fontSize: 15, fontWeight: '800' },
}); }
