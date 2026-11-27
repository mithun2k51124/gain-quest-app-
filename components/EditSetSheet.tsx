// components/EditSetSheet.tsx — fix or delete a set that was already logged (a typo, or voice
// hearing 160 instead of 60). PRs, streaks, muscle recovery and History update to match.
import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Modal, TextInput } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../contexts/ThemeContext';
import { useCustomAlert } from '../contexts/AlertContext';
import { ExerciseLog, deleteExerciseLog, updateExerciseLog, isRepsOnly } from '../db/database';

export function EditSetSheet({ log, onClose, onChanged }: {
  log: ExerciseLog | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { C } = useTheme();
  const styles = makeStyles(C);
  const { showAlert } = useCustomAlert();
  const [sets, setSets] = useState('');
  const [reps, setReps] = useState('');
  const [kg, setKg] = useState('');

  useEffect(() => {
    if (log) { setSets(String(log.sets || 1)); setReps(String(log.reps)); setKg(String(log.weight)); }
  }, [log]);

  if (!log) return null;
  const bodyweight = isRepsOnly(log.exercise_name);
  const nSets = parseInt(sets, 10), nReps = parseInt(reps, 10), nKg = parseFloat(kg.replace(',', '.'));
  const valid = nSets >= 1 && nSets <= 50 && nReps >= 1 && nReps <= 500 && (bodyweight || (nKg >= 0 && nKg <= 1000));

  const save = () => {
    if (!valid) return;
    updateExerciseLog(log.id, nSets, nReps, bodyweight ? 0 : Math.round(nKg * 100) / 100);
    onChanged();
    onClose();
  };

  const remove = () => {
    showAlert('Delete this set?', `${log.exercise_name}: ${log.sets > 1 ? `${log.sets}×` : ''}${log.reps}${log.weight > 0 ? ` × ${log.weight} kg` : ' reps'}. PRs and streaks will update.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => { deleteExerciseLog(log.id); onChanged(); onClose(); } },
    ]);
  };

  // A plain function (not a component), so the text box keeps focus while typing
  const field = (label: string, value: string, onChange: (t: string) => void, decimal = false) => (
    <View style={styles.field} key={label}>
      <Text style={styles.fieldLbl}>{label}</Text>
      <TextInput value={value} onChangeText={t => onChange(t.replace(decimal ? /[^0-9.,]/g : /[^0-9]/g, ''))}
        keyboardType={decimal ? 'decimal-pad' : 'number-pad'} style={styles.input} maxLength={6} selectTextOnFocus />
    </View>
  );

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={onClose}>
        <TouchableOpacity activeOpacity={1} onPress={e => e.stopPropagation()} style={styles.card}>
          <View style={styles.head}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title} numberOfLines={2}>{log.exercise_name}</Text>
              <Text style={styles.sub}>Fix the numbers, or delete the set</Text>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={10} accessibilityLabel="Close">
              <Ionicons name="close" size={22} color={C.muted} />
            </TouchableOpacity>
          </View>

          <View style={styles.row}>
            {field('SETS', sets, setSets)}
            {field('REPS', reps, setReps)}
            {!bodyweight && field('KG', kg, setKg, true)}
          </View>

          <TouchableOpacity onPress={save} disabled={!valid} activeOpacity={0.85}
            style={[styles.saveBtn, { backgroundColor: C.accent }, !valid && { opacity: 0.4 }]}>
            <Ionicons name="checkmark-circle" size={18} color="#fff" />
            <Text style={styles.saveTxt}>Save changes</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={remove} activeOpacity={0.8} style={styles.delBtn}>
            <Ionicons name="trash-outline" size={16} color={C.red} />
            <Text style={[styles.delTxt, { color: C.red }]}>Delete set</Text>
          </TouchableOpacity>
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  );
}

function makeStyles(C: any) {
  return StyleSheet.create({
    // Sits high on the screen so the number keyboard never covers it
    overlay:  { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-start', paddingTop: 110, paddingHorizontal: 20 },
    card:     { backgroundColor: C.card, borderRadius: 22, padding: 18, borderWidth: 1, borderColor: C.border },
    head:     { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginBottom: 14 },
    title:    { fontSize: 17, fontWeight: '800', color: C.text },
    sub:      { fontSize: 12, color: C.muted, marginTop: 3 },
    row:      { flexDirection: 'row', gap: 10 },
    field:    { flex: 1 },
    fieldLbl: { fontSize: 11, fontWeight: '800', color: C.muted, letterSpacing: 0.5, marginBottom: 6, textAlign: 'center' },
    input:    { backgroundColor: C.bg, borderWidth: 1.5, borderColor: C.border, borderRadius: 12, paddingVertical: 10, fontSize: 20, fontWeight: '800', color: C.text, textAlign: 'center' },
    saveBtn:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 14, paddingVertical: 13, marginTop: 16 },
    saveTxt:  { color: '#fff', fontSize: 15, fontWeight: '800' },
    delBtn:   { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 12, marginTop: 4 },
    delTxt:   { fontSize: 14, fontWeight: '800' },
  });
}
