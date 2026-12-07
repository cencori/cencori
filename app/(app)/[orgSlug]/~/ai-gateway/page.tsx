'use client';

import { use } from 'react';
import { DiscoverSquareIcon } from '@hugeicons/core-free-icons';
import { ProjectPickerLanding } from '@/components/dashboard/ProjectPickerLanding';

interface PageProps {
    params: Promise<{ orgSlug: string }>;
}

export default function OrgAiGatewayPickerPage({ params }: PageProps) {
    const { orgSlug } = use(params);
    return (
        <ProjectPickerLanding
            orgSlug={orgSlug}
            title="Models"
            subtitle="Select a project to see its model calls."
            icon={DiscoverSquareIcon}
            destinationSuffix="ai-gateway"
            emptyStateBody="Model usage is scoped per project. Create a project to start calling models."
        />
    );
}
