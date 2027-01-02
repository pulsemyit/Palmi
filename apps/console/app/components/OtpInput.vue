<script setup lang="ts">
// Champ d'un code à six chiffres. Pas de `maxlength` : le navigateur couperait « 123 456 » collé avant que les
// espaces soient retirés (#527). La saisie est réduite à ses chiffres, puis à six.
const model = defineModel<string>({ required: true })

/** `typed` : le texte d'une frappe, `null` pour un collage ou un remplissage automatique. */
function apply(input: HTMLInputElement, typed: string | null) {
  const raw = input.value
  let digits = raw.replace(/\D/g, '')
  // Le curseur reste après le même nombre de chiffres qu'avant la réécriture.
  let caret = raw.slice(0, input.selectionStart ?? raw.length).replace(/\D/g, '').length
  // Une frappe en trop dans un code complet est ignorée, elle ne chasse pas le dernier chiffre.
  if (typed?.length === 1 && digits.length > 6) {
    digits = model.value
    if (/\d/.test(typed)) caret -= 1
  }
  digits = digits.slice(0, 6)
  // Écrit dans le champ même quand le modèle ne change pas (septième chiffre, lettre) : Vue ne le redessine pas.
  if (raw !== digits) {
    input.value = digits
    input.setSelectionRange(Math.min(caret, digits.length), Math.min(caret, digits.length))
  }
  model.value = digits
}

function onInput(event: Event) {
  const { isComposing, inputType, data } = event as InputEvent
  // Réécrire le champ pendant une composition la casserait : on attend sa fin.
  if (isComposing) return
  apply(event.target as HTMLInputElement, inputType === 'insertText' ? data : null)
}

function onCompositionEnd(event: CompositionEvent) {
  apply(event.target as HTMLInputElement, event.data)
}
</script>

<template>
  <input :value="model" inputmode="numeric" autocomplete="one-time-code" @input="onInput" @compositionend="onCompositionEnd">
</template>
