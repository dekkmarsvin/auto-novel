<script setup lang="ts">
import CommentList from './comment/CommentList.vue';
import { commentsAvailable } from '@/config';
defineProps<{ site: string; warning?: string; hideComment: boolean }>();
</script>

<template>
  <section v-if="commentsAvailable(hideComment)" class="mt-6">
    <CommentList :site="site" :warning="warning" />
  </section>
</template>
