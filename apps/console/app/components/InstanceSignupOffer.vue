<script setup lang="ts">
// Ce que propose l'inscription libre d'une instance auto-hébergée, et à qui (ADR 0046) : réseaux, plafonds, textes.
import type { InstanceSignupStatus } from '#shared/signup'

import { intlLocale } from '~/utils/parc-format'

defineProps<{ offer: NonNullable<InstanceSignupStatus['offer']> }>()

const { locale } = useI18n()
const num = (n: number) => new Intl.NumberFormat(intlLocale(locale.value)).format(n)
</script>

<template>
  <dl class="m-0 grid grid-cols-1 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)] gap-x-4 gap-y-2 text-ui">
    <dt class="text-(--text-2)">{{ $t('server.signup.offer.networks') }}</dt>
    <dd class="m-0 flex flex-wrap gap-x-3 gap-y-1"><code v-for="n in offer.networks" :key="n" class="font-mono text-small break-all">{{ n }}</code></dd>
    <dt class="text-(--text-2)">{{ $t('server.signup.offer.maxPerIpPerDay') }}</dt>
    <dd class="m-0">{{ num(offer.maxPerIpPerDay) }}</dd>
    <dt class="text-(--text-2)">{{ $t('server.signup.offer.maxPerDay') }}</dt>
    <dd class="m-0">{{ num(offer.maxPerDay) }}</dd>
    <dt class="text-(--text-2)">{{ $t('server.signup.offer.maxOrgs') }}</dt>
    <dd class="m-0">{{ num(offer.maxOrgs) }}</dd>
    <dt class="text-(--text-2)">{{ $t('server.signup.offer.documents') }}</dt>
    <dd class="m-0 flex flex-col gap-1">
      <span v-for="d in offer.documents" :key="d.document"><a :href="d.url" target="_blank" rel="noopener">{{ $t(`signup.documents.${d.document}`) }}</a> <span class="text-(--text-3)">({{ d.version }})</span></span>
    </dd>
  </dl>
</template>
