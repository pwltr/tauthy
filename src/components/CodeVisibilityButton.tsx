import { useTranslation } from 'react-i18next'
import IconButton from '@mui/material/IconButton'
import VisibilityIcon from '@mui/icons-material/Visibility'
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff'

type CodeVisibilityButtonProps = {
  name: string
  revealed: boolean
  onToggle: () => void
  tabIndex?: number
}

const CodeVisibilityButton = ({
  name,
  revealed,
  onToggle,
  tabIndex,
}: CodeVisibilityButtonProps) => {
  const { t } = useTranslation()
  const label = t(revealed ? 'codes.concealCode' : 'codes.revealCode', { name })
  return (
    <IconButton
      aria-label={label}
      title={label}
      size="small"
      tabIndex={tabIndex}
      onClick={(event) => {
        event.stopPropagation()
        onToggle()
      }}
    >
      {revealed ? <VisibilityOffIcon fontSize="small" /> : <VisibilityIcon fontSize="small" />}
    </IconButton>
  )
}

export default CodeVisibilityButton
