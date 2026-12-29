// Suivi de la session par la coque (#290) : tout changement de personne ou d'organisation, venu de cet onglet
// ou d'un autre, est annoncé et l'écran est remonté (`SessionScopeBoundary.vue`).

/** À appeler une fois par la coque, avant tout `await`. Rend la clé de l'écran. */
export function useSessionScopeFollow() {
  const { t } = useI18n()
  const toast = useToast()
  const { session, organizations } = useConsole()

  // `sync` : la portée change dans le même tour que l'affichage, avant tout appel des composants.
  watch(session, (state) => void observeShellSession(state), { immediate: true, flush: 'sync' })

  watch(sessionScope.change, ({ from, to }) => {
    // Autre personne : la page entière est rechargée, rien de la précédente ne reste en mémoire. Une seule
    // fois : au rechargement, la première identité connue n'est pas un changement.
    if (from?.userId !== to?.userId) {
      reloadNuxtApp({ force: true })
      return
    }
    const held = takeHeldBack()
    const name = (organizations.value.data ?? []).find((o) => o.id === to?.organizationId)?.name
    if (!held && (!name || !from?.organizationId)) return
    toast.add({
      title: t('org.switched', { name: name ?? t('org.none') }),
      // Ce qui est perdu, puis, si un appel a été retenu, l'action à vérifier (#433).
      description: held ? `${t('org.switchedLost')} ${t('org.heldBack')}` : t('org.switchedLost'),
      // Assez longtemps pour être lue : une action est peut-être à refaire.
      ...(held ? { duration: 12_000 } : {}),
      icon: held ? 'i-material-symbols-warning-outline-rounded' : 'i-material-symbols-check-circle-outline-rounded',
    })
  })

  return computed(() => sessionScope.change.value.epoch)
}
